export const USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export const PROVIDER_TIMEOUT_MS = 6000;

const PROVIDER_HOSTS = {
    songsterr: ['www.songsterr.com', 'songsterr.com'],
    ug: ['tabs.ultimate-guitar.com', 'www.ultimate-guitar.com', 'ultimate-guitar.com'],
    cifraclub: ['www.cifraclub.com.br', 'cifraclub.com.br']
};

export function isValidSource(source) {
    return Object.prototype.hasOwnProperty.call(PROVIDER_HOSTS, source);
}

export function validateSourceUrl(source, rawUrl) {
    if (!isValidSource(source)) {
        throw new Error(`Unsupported source: ${source}`);
    }
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('Invalid URL');
    }
    if (parsed.protocol !== 'https:') {
        throw new Error('Only HTTPS URLs are allowed');
    }
    if (parsed.username || parsed.password) {
        throw new Error('URL credentials are not allowed');
    }
    const host = parsed.hostname.toLowerCase();
    if (!PROVIDER_HOSTS[source].includes(host)) {
        throw new Error(`URL host "${host}" is not allowed for source "${source}"`);
    }
    return parsed.href;
}

export class BlockedError extends Error {
    constructor(source, message) {
        super(message || `Upstream blocked request for ${source || 'provider'}`);
        this.name = 'BlockedError';
        this.blocked = true;
        this.source = source || null;
    }
}

export const CHALLENGE_RE = /challenge-platform|cf-challenge|__cf_chl_|just a moment\.\.\./i;

export async function fetchWithTimeout(url, options = {}, timeoutMs = PROVIDER_TIMEOUT_MS, source = null) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            ...options,
            headers: {
                'User-Agent': USER_AGENT,
                Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
                ...(options.headers || {})
            },
            signal: controller.signal
        });
        const mitigated = (res.headers.get('cf-mitigated') || '').toLowerCase();
        if (mitigated.includes('challenge')) {
            throw new BlockedError(source, `Upstream bot challenge (cf-mitigated) for ${source || 'source'}`);
        }
        if (res.status === 403 || res.status === 429 || res.status === 503) {
            throw new BlockedError(source, `Upstream blocked request (HTTP ${res.status})`);
        }
        if (!res.ok) {
            throw new Error(`Upstream HTTP ${res.status}`);
        }
        return res;
    } finally {
        clearTimeout(timer);
    }
}

export async function withTimeout(promiseFactory, timeoutMs = PROVIDER_TIMEOUT_MS) {
    const controller = new AbortController();
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`Timed out after ${timeoutMs}ms`));
        }, timeoutMs);
    });
    try {
        return await Promise.race([promiseFactory(controller.signal), timeoutPromise]);
    } finally {
        clearTimeout(timer);
    }
}

const NAMED_ENTITIES = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&#x27;': "'",
    '&apos;': "'",
    '&nbsp;': ' '
};

export function decodeHtmlEntities(str) {
    if (!str || !str.includes('&')) return str || '';
    return str.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#x27|#(\d+)|#x([0-9a-fA-F]+));/g, (m, dec, hex) => {
        if (NAMED_ENTITIES[m]) return NAMED_ENTITIES[m];
        if (dec) return String.fromCodePoint(parseInt(dec, 10));
        if (hex) return String.fromCodePoint(parseInt(hex, 16));
        return m;
    });
}

export function normalizeChordText(text) {
    return (text || '')
        .replace(/\u200b/g, '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trimEnd())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function appendChordWithSpace(chordLine, chord, targetLen = 0) {
    if (chordLine.length > 0 && !/\s$/.test(chordLine)) {
        chordLine += ' ';
    }
    while (chordLine.length < targetLen) {
        chordLine += ' ';
    }
    return chordLine + chord;
}

export async function drainStream(response) {
    if (!response.body) return;
    await response.arrayBuffer();
}

