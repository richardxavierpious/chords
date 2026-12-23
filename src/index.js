import * as cifraclub from './providers/cifraclub.js';
import * as songsterr from './providers/songsterr.js';
import * as ug from './providers/ug.js';
import { isValidSource, PROVIDER_TIMEOUT_MS, validateSourceUrl, withTimeout } from './providers/shared.js';

const PROVIDERS = { songsterr, ug, cifraclub };
const DEFAULT_SOURCES = ['cifraclub'];
const SEARCH_CACHE_CONTROL = 'public, max-age=900, stale-while-revalidate=300';
const FETCH_CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=3600';

function jsonResponse(body, status = 200, cacheControl = 'no-store') {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': status >= 400 ? 'no-store' : cacheControl
        }
    });
}

function parseSourcesParam(raw) {
    if (!raw) return [...DEFAULT_SOURCES];
    const unique = new Set(
        raw
            .split(',')
            .map(s => s.trim().toLowerCase())
            .filter(isValidSource)
    );
    return unique.size > 0 ? Array.from(unique) : [...DEFAULT_SOURCES];
}

function interleaveResults(groups) {
    const merged = [];
    const maxLen = groups.reduce((m, g) => Math.max(m, g.length), 0);
    for (let i = 0; i < maxLen; i++) {
        for (const group of groups) {
            if (i < group.length) merged.push(group[i]);
        }
    }
    return merged;
}

async function handleSearch(url) {
    const query = (url.searchParams.get('q') || '').trim();
    if (!query) {
        return jsonResponse({ error: 'Missing required query parameter: q' }, 400);
    }

    const sources = parseSourcesParam(url.searchParams.get('sources'));
    const settled = await Promise.allSettled(
        sources.map(source => withTimeout(signal => PROVIDERS[source].search(query, signal), PROVIDER_TIMEOUT_MS))
    );

    const groups = [];
    const errors = {};
    settled.forEach((outcome, idx) => {
        const source = sources[idx];
        if (outcome.status === 'fulfilled') {
            groups.push(outcome.value || []);
        } else {
            errors[source] = outcome.reason?.message || 'Provider error';
        }
    });

    const results = interleaveResults(groups);
    const cacheControl =
        Object.keys(errors).length === 0 && results.length > 0 ? SEARCH_CACHE_CONTROL : 'no-store';
    return jsonResponse({ query, results, errors }, 200, cacheControl);
}

async function handleFetch(url) {
    const source = (url.searchParams.get('source') || '').trim().toLowerCase();
    const rawTarget = url.searchParams.get('url') || '';
    if (!source || !rawTarget) {
        return jsonResponse({ error: 'Missing required query parameters: source and url' }, 400);
    }

    let safeUrl;
    try {
        safeUrl = validateSourceUrl(source, rawTarget);
    } catch (err) {
        return jsonResponse({ error: err.message }, 400);
    }

    try {
        const chart = await withTimeout(signal => PROVIDERS[source].fetchChart(safeUrl, signal), PROVIDER_TIMEOUT_MS);
        return jsonResponse(chart, 200, FETCH_CACHE_CONTROL);
    } catch (err) {
        if (err?.blocked) {
            return jsonResponse(
                { error: err.message, blocked: true, source: err.source || source },
                502,
                'no-store'
            );
        }
        return jsonResponse({ error: err?.message || 'Failed to fetch chord chart' }, 502, 'no-store');
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (request.method === 'GET' && url.pathname === '/api/search') {
            return handleSearch(url);
        }
        if (request.method === 'GET' && url.pathname === '/api/fetch') {
            return handleFetch(url);
        }

        return env.ASSETS.fetch(request);
    }
};

