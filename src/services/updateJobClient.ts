import type { Socket } from 'socket.io-client';

/**
 * Client side of the resumable updates (see server/updateJobs.js).
 *
 * The browser suspends the page when it goes to the background, and on iOS
 * nothing — not even a worker — keeps running there. So a dropped connection is
 * not a failure: the server carries on, and on return we ask for what we missed.
 */
export type UpdateKind = 'price' | 'history';

export interface UpdateToken {
    isin: string;
    source: string;
    beginDate?: string;
}

interface JobEvent { jobId?: string }

export interface UpdateJobCallbacks<Item> {
    onProgress: (isin: string, status: 'processing') => void;
    onItem: (kind: UpdateKind, item: Item) => void;
    /** Exactly once per job; `error` is set when it ended without completing. */
    onEnd: (kind: UpdateKind, error?: string) => void;
    onReconnecting: (reconnecting: boolean) => void;
    /** A job started before the page was reloaded was found still on the server. */
    onRestored: (kind: UpdateKind, isins: string[]) => void;
}

interface Options {
    storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    isHidden?: () => boolean;
    /** How long to keep trying, page in the foreground, before giving up. */
    giveUpMs?: number;
    ackTimeoutMs?: number;
}

interface ActiveJob {
    id: string;
    kind: UpdateKind;
    /** Tokens without a result yet; null for a job restored after a reload. */
    pending: Map<string, UpdateToken> | null;
    privateKey?: string;
}

type ResumeReply = { found: false } | { found: true; isins: string[] };

// Only the job id is stored: no tickers and no key in clear, even with local encryption on.
const STORAGE_KEY = 'portfolio_active_update_job';

// crypto.randomUUID is missing on plain-http LAN addresses, getRandomValues is not.
const newJobId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

export class UpdateJobClient<Item extends { isin: string }> {
    private job: ActiveJob | null;
    private giveUpTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly unsubscribe: Array<() => void> = [];
    private readonly socket: Socket;
    private readonly callbacks: UpdateJobCallbacks<Item>;
    private readonly storage?: Options['storage'];
    private readonly isHidden: () => boolean;
    private readonly giveUpMs: number;
    private readonly ackTimeoutMs: number;

    constructor(socket: Socket, callbacks: UpdateJobCallbacks<Item>, options: Options = {}) {
        this.socket = socket;
        this.callbacks = callbacks;
        this.storage = options.storage;
        this.isHidden = options.isHidden ?? (() => false);
        this.giveUpMs = options.giveUpMs ?? 60_000;
        this.ackTimeoutMs = options.ackTimeoutMs ?? 6_000;
        this.job = this.readStored();

        for (const kind of ['price', 'history'] as const) {
            this.listen(`${kind}_update_progress`, (e: JobEvent & { isin: string; status: 'processing' }) => {
                if (this.isCurrent(e)) callbacks.onProgress(e.isin, e.status);
            });
            this.listen(`${kind}_update_item`, (e: JobEvent & Item) => {
                if (!this.isCurrent(e)) return;
                this.job?.pending?.delete(e.isin);
                callbacks.onItem(kind, e);
            });
            this.listen(`${kind}_update_complete`, (e: JobEvent) => {
                if (this.isCurrent(e)) this.end();
            });
            this.listen(`${kind}_update_error`, (e: JobEvent & { message: string }) => {
                if (this.isCurrent(e)) this.end(e.message);
            });
        }
        this.listen('connect', () => {
            this.clearGiveUp();
            this.sync();
        });
        this.listen('disconnect', () => this.connectionLost());
        this.listen('connect_error', () => this.connectionLost());
        if (socket.connected) this.sync();
    }

    start(kind: UpdateKind, tokens: UpdateToken[], privateKey?: string) {
        this.job = { id: newJobId(), kind, pending: new Map(tokens.map(t => [t.isin, t])), privateKey };
        this.writeStored();
        if (this.socket.connected) this.request(this.job);
        else {
            this.connectionLost();
            this.socket.connect();
        }
    }

    /** The page is in the foreground again: check the connection and catch up. */
    wake() {
        if (!this.job) return;
        // A timer armed before the suspension would otherwise fire right now.
        this.clearGiveUp();
        if (!this.socket.connected) this.connectionLost();
        this.sync();
    }

    dispose() {
        this.clearGiveUp();
        this.unsubscribe.forEach(off => off());
        this.job = null; // the stored id stays, for the next page load
    }

    private listen<E>(event: string, handler: (payload: E) => void) {
        this.socket.on(event, handler);
        this.unsubscribe.push(() => this.socket.off(event, handler));
    }

    private isCurrent(e: JobEvent) {
        return !!this.job && e.jobId === this.job.id;
    }

    private sync() {
        const job = this.job;
        if (!job) return;
        if (!this.socket.connected) {
            this.socket.connect();
            return;
        }
        const isins = job.pending ? [...job.pending.keys()] : undefined;
        this.socket.timeout(this.ackTimeoutMs).emit('resume_update', { jobId: job.id, isins }, (err: Error | null, reply?: ResumeReply) => {
            if (this.job !== job) return;
            if (err || !reply) return this.reconnect();
            if (reply.found) {
                if (!job.pending) {
                    // The rest of the token is only needed to ask again, which a
                    // restored job never does (its key and dates are gone).
                    this.callbacks.onRestored(job.kind, reply.isins);
                }
                return;
            }
            // Unknown to the server: never received, or lost in a restart.
            if (!job.pending) this.forget();
            else if (job.pending.size === 0) this.end();
            else this.request(job);
        });
    }

    private request(job: ActiveJob) {
        this.socket.timeout(this.ackTimeoutMs).emit(
            `request_${job.kind}_update`,
            { jobId: job.id, tokens: [...(job.pending?.values() ?? [])], privateKey: job.privateKey },
            (err: Error | null) => { if (err && this.job === job) this.reconnect(); },
        );
    }

    /** No answer on a socket that claims to be open: it died while suspended. */
    private reconnect() {
        if (!this.socket.connected) return; // already reconnecting by itself
        this.socket.disconnect();
        this.socket.connect();
    }

    private connectionLost() {
        if (!this.job || this.giveUpTimer) return;
        this.callbacks.onReconnecting(true);
        this.armGiveUp();
    }

    private armGiveUp() {
        this.giveUpTimer = setTimeout(() => {
            if (this.isHidden()) this.armGiveUp();
            else this.end('Network Error: could not reach the server');
        }, this.giveUpMs);
    }

    private clearGiveUp() {
        if (this.giveUpTimer) clearTimeout(this.giveUpTimer);
        this.giveUpTimer = null;
        this.callbacks.onReconnecting(false);
    }

    private end(error?: string) {
        const job = this.job;
        if (!job) return;
        this.forget();
        // Lets the server free the results early.
        if (this.socket.connected) this.socket.emit('update_received', { jobId: job.id });
        this.callbacks.onEnd(job.kind, error);
    }

    private forget() {
        this.job = null;
        this.clearGiveUp();
        this.storage?.removeItem(STORAGE_KEY);
    }

    private writeStored() {
        if (this.job) this.storage?.setItem(STORAGE_KEY, JSON.stringify({ id: this.job.id, kind: this.job.kind }));
    }

    private readStored(): ActiveJob | null {
        try {
            const saved = JSON.parse(this.storage?.getItem(STORAGE_KEY) ?? 'null');
            if (typeof saved?.id !== 'string' || (saved.kind !== 'price' && saved.kind !== 'history')) return null;
            return { id: saved.id, kind: saved.kind, pending: null };
        } catch {
            return null;
        }
    }
}
