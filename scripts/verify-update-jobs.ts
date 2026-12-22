// Checks for the resumable price/history updates: a real Socket.IO server with
// server/updateJobs.js and the real client, over connections that drop, freeze
// or reload the way a suspended mobile page does. No scraping involved.
// Run with: npx esbuild scripts/verify-update-jobs.ts --bundle --platform=node --packages=external --format=esm --outfile=node_modules/.verify-update-jobs.mjs && node node_modules/.verify-update-jobs.mjs
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { UpdateJobClient, type UpdateKind } from '../src/services/updateJobClient';
// @ts-expect-error plain JS module
import { attachJob, createJob, detachSocket, dropJob, getJob } from '../server/updateJobs.js';

const assertEq = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    console.log(`ok ${label}`);
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (label: string, cond: () => boolean, ms = 8000) => {
    for (const end = Date.now() + ms; !cond();) {
        if (Date.now() > end) throw new Error(`${label}: timed out`);
        await sleep(10);
    }
};

type Item = { isin: string; price: number };
const STEP_MS = 100;
const tokens = ['A', 'B', 'C', 'D'].map(isin => ({ isin, source: 'ETF' }));
const all = tokens.map(t => t.isin);

/** Same wiring as server/index.js, with a timer instead of the scraper. */
async function startServer() {
    const http = createServer();
    const server = new Server(http);
    const state = { runs: 0, deafRequests: 0, deafResumes: false, tokens: [] as string[][] };
    server.on('connection', socket => {
        socket.on('request_price_update', async (payload, ack) => {
            if (state.deafRequests > 0) { state.deafRequests--; return; }
            ack();
            const running = getJob(payload.jobId);
            if (running) return attachJob(running, socket);
            state.runs++;
            state.tokens.push(payload.tokens.map((t: Item) => t.isin));
            const job = createJob({ id: payload.jobId, kind: 'price', tokens: payload.tokens, socket });
            for (const { isin } of payload.tokens) {
                job.processing(isin);
                await sleep(STEP_MS);
                job.item({ isin, price: 1 });
            }
            job.complete('done');
        });
        socket.on('resume_update', (payload, ack) => {
            const job = getJob(payload.jobId);
            if (!job) return ack({ found: false });
            ack({ found: true, isins: job.isins });
            attachJob(job, socket, payload.isins);
        });
        socket.on('update_received', payload => dropJob(payload.jobId));
        socket.on('disconnect', () => detachSocket(socket));
    });
    await new Promise<void>(r => http.listen(0, r));
    return { server, state, url: `http://localhost:${(http.address() as AddressInfo).port}` };
}

function memoryStorage() {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => { map.set(k, v); },
        removeItem: (k: string) => { map.delete(k); },
    };
}

function startClient(url: string, storage = memoryStorage(), options = {}) {
    const socket = io(url, { forceNew: true, reconnectionDelay: 50, reconnectionDelayMax: 100 });
    const log = { items: [] as string[], ends: [] as Array<string | null>, restored: [] as string[], reconnecting: false };
    const client = new UpdateJobClient<Item>(socket, {
        onProgress: () => {},
        onItem: (_kind: UpdateKind, item) => log.items.push(item.isin),
        onEnd: (_kind, error) => log.ends.push(error ?? null),
        onReconnecting: r => { log.reconnecting = r; },
        onRestored: (_kind, isins) => { log.restored = isins; },
    }, { storage, ackTimeoutMs: 300, giveUpMs: 500, ...options });
    return { socket, client, log, storage, close: () => { client.dispose(); socket.close(); } };
}

const scenarios: Record<string, () => Promise<void>> = {
    async plain() {
        const s = await startServer(), c = startClient(s.url);
        c.client.start('price', tokens);
        await until('plain', () => c.log.ends.length > 0);
        assertEq('plain: every item once, then the end', [c.log.items, c.log.ends], [all, [null]]);
        assertEq('plain: nothing left in storage', c.storage.map.size, 0);
        c.close(); s.server.close();
    },
    async suspended() {
        const s = await startServer(), c = startClient(s.url, undefined, { giveUpMs: 5000 });
        c.client.start('price', tokens);
        await until('first item', () => c.log.items.length === 1);
        c.socket.disconnect();
        await sleep(STEP_MS * 5); // the job ends with nobody listening
        assertEq('suspended: not reported as an error', [c.log.ends, c.log.reconnecting], [[], true]);
        c.client.wake();
        await until('suspended', () => c.log.ends.length > 0);
        assertEq('suspended: missed items replayed, none twice', [c.log.items, c.log.ends], [all, [null]]);
        assertEq('suspended: one run on the server', s.state.runs, 1);
        c.close(); s.server.close();
    },
    async unanswered() {
        // The request leaves on a dead connection: no answer, so reconnect and retry.
        const s = await startServer(), c = startClient(s.url);
        await until('connected', () => c.socket.connected);
        s.state.deafRequests = 1;
        c.client.start('price', tokens);
        await until('unanswered', () => c.log.ends.length > 0);
        assertEq('unanswered request is retried', [c.log.items, c.log.ends, s.state.runs], [all, [null], 1]);
        c.close(); s.server.close();
    },
    async reloaded() {
        const s = await startServer(), first = startClient(s.url);
        first.client.start('price', tokens);
        await until('first item', () => first.log.items.length === 1);
        first.close();
        const second = startClient(s.url, first.storage);
        await until('reloaded', () => second.log.ends.length > 0);
        assertEq('reloaded: list restored, all items back', [second.log.restored, second.log.items, second.log.ends], [all, all, [null]]);
        assertEq('reloaded: one run on the server', s.state.runs, 1);
        second.close(); s.server.close();
    },
    async forgotten() {
        // The server restarted: only what is still missing is asked again.
        const a = await startServer(), b = await startServer();
        const c = startClient(a.url, undefined, { giveUpMs: 5000 });
        c.client.start('price', tokens);
        await until('two items', () => c.log.items.length === 2);
        c.socket.disconnect();
        await sleep(STEP_MS * 4);
        dropJob(JSON.parse([...c.storage.map.values()][0]).id);
        (c.socket.io as unknown as { uri: string }).uri = b.url;
        c.client.wake();
        await until('forgotten', () => c.log.ends.length > 0);
        assertEq('forgotten: asks only for the rest', [b.state.tokens, c.log.items, c.log.ends], [[['C', 'D']], all, [null]]);
        c.close(); a.server.close(); b.server.close();
    },
    async expired() {
        const s = await startServer(), storage = memoryStorage();
        storage.setItem('portfolio_active_update_job', JSON.stringify({ id: 'f'.repeat(32), kind: 'price' }));
        const c = startClient(s.url, storage);
        await until('expired', () => storage.map.size === 0);
        assertEq('expired job after a reload is dropped silently', [c.log.ends, c.log.restored, s.state.runs], [[], [], 0]);
        c.close(); s.server.close();
    },
    async unreachable() {
        let hidden = true;
        const c = startClient('http://localhost:9', undefined, { isHidden: () => hidden });
        c.client.start('price', tokens);
        await sleep(1200);
        assertEq('unreachable: never gives up while hidden', c.log.ends, []);
        hidden = false;
        c.client.wake();
        await until('unreachable', () => c.log.ends.length > 0);
        assertEq('unreachable: gives up in the foreground', c.log.ends, ['Network Error: could not reach the server']);
        c.close();
    },
};

await Promise.all(Object.values(scenarios).map(run => run()));
console.log('All update job checks passed');
process.exit(0);
