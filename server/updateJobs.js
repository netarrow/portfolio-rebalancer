// Resumable price/history update jobs.
//
// Mobile browsers (iOS Safari above all) suspend the page and drop its socket as
// soon as the app goes to the background. The scrape itself runs here and never
// depended on that socket — only the results did, because they were emitted to a
// connection that no longer existed. A job keeps them, so a client that comes
// back with the job's id gets everything it missed and then follows live.
//
// Jobs are held in memory only: a restart forgets them, and the client then
// simply asks again for whatever is still missing.
import { randomUUID } from 'crypto';

const JOB_TTL_MS = Number(process.env.UPDATE_JOB_TTL_MS || 30 * 60 * 1000);
const MAX_FINISHED_JOBS = 30;

const jobs = new Map(); // jobId -> job, oldest first

// The id is the only thing protecting a job's results: require a long one.
function isValidJobId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9-]{32,64}$/.test(id);
}

export function getJob(id) {
    return isValidJobId(id) ? jobs.get(id) : undefined;
}

export function dropJob(id) {
    const job = getJob(id);
    // A job still running keeps its entry, so a repeated request can't start it twice.
    if (!job?.terminal) return;
    clearTimeout(job.timer);
    jobs.delete(id);
}

function trimFinishedJobs() {
    const finished = [...jobs.values()].filter(j => j.terminal);
    finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_JOBS)).forEach(j => dropJob(j.id));
}

/** kind: 'price' | 'history' — the prefix of every event the job emits. */
export function createJob({ id, kind, tokens, socket }) {
    const job = {
        id: isValidJobId(id) ? id : randomUUID(),
        kind,
        isins: tokens.map(t => t?.isin),
        sockets: new Set([socket]),
        started: new Set(),
        results: new Map(),
        terminal: null, // { event, payload } once finished
        timer: null,
    };

    const send = (event, payload) => {
        for (const s of job.sockets) s.emit(event, { ...payload, jobId: job.id });
    };

    job.processing = (isin) => {
        job.started.add(isin);
        send(`${kind}_update_progress`, { isin, status: 'processing' });
    };
    job.item = (result) => {
        job.results.set(result.isin, result);
        send(`${kind}_update_item`, result);
    };
    const finish = (event, payload) => {
        job.terminal = { event, payload };
        job.timer = setTimeout(() => dropJob(job.id), JOB_TTL_MS);
        job.timer.unref?.();
        send(event, payload);
        trimFinishedJobs();
    };
    job.complete = (message) => finish(`${kind}_update_complete`, { message });
    job.fail = (message) => finish(`${kind}_update_error`, { message });

    jobs.set(job.id, job);
    return job;
}

/** Follow the job from `socket`, first replaying what it knows about `isins` (default: all). */
export function attachJob(job, socket, isins) {
    job.sockets.add(socket);
    for (const isin of Array.isArray(isins) ? isins : job.isins) {
        if (job.results.has(isin)) {
            socket.emit(`${job.kind}_update_item`, { ...job.results.get(isin), jobId: job.id });
        } else if (job.started.has(isin)) {
            socket.emit(`${job.kind}_update_progress`, { isin, status: 'processing', jobId: job.id });
        }
    }
    if (job.terminal) socket.emit(job.terminal.event, { ...job.terminal.payload, jobId: job.id });
}

export function detachSocket(socket) {
    for (const job of jobs.values()) job.sockets.delete(socket);
}
