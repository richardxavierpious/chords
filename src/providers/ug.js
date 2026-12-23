import { BlockedError, CHALLENGE_RE, decodeHtmlEntities, drainStream, fetchWithTimeout, normalizeChordText } from './shared.js';

async function extractJsStore(response) {
    let raw = null;
    let sawChallenge = false;
    let probe = '';
    const rewriter = new HTMLRewriter()
        .on('.js-store', {
            element(el) {
                if (raw === null) {
                    raw = el.getAttribute('data-content');
                }
            }
        })
        .on('title, script', {
            text(chunk) {
                if (!sawChallenge && probe.length < 4096) {
                    probe += chunk.text;
                    if (CHALLENGE_RE.test(probe)) sawChallenge = true;
                }
            }
        });
    await drainStream(rewriter.transform(response));
    if (!raw) {
        throw new BlockedError(
            'ug',
            sawChallenge
                ? 'Ultimate Guitar returned a bot challenge page'
                : 'Ultimate Guitar page data (.js-store) missing or blocked'
        );
    }
    const jsonStr = decodeHtmlEntities(raw);
    return JSON.parse(jsonStr);
}

function normalizeUgContent(rawContent) {
    const cleaned = (rawContent || '')
        .replace(/\r\n?/g, '\n')
        .replace(/\[\/?tab\]/g, '')
        .replace(/\[\/ch\]\[ch\]/g, '[/ch] [ch]')
        .replace(/\[\/?ch\]/g, '');

    const lines = cleaned.split('\n').map(line => {
        const trimmed = line.trim();
        if (/^\[[^\]]+\]:?$/.test(trimmed)) {
            return trimmed.replace(/:$/, '');
        }
        return line.trimEnd();
    });

    return normalizeChordText(lines.join('\n'));
}

export async function search(query, signal) {
    const searchUrl = `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(query)}&type=300`;
    const res = await fetchWithTimeout(searchUrl, { signal }, undefined, 'ug');
    const data = await extractJsStore(res);
    const results = data?.store?.page?.data?.results;
    if (!Array.isArray(results)) {
        return [];
    }

    return results
        .filter(r => r && r.type === 'Chords' && r.tab_url && r.tab_access_type !== 'closed')
        .slice(0, 15)
        .map(r => ({
            source: 'ug',
            title: r.song_name || r.localized_song_name || 'Unknown Title',
            artist: r.artist_name || r.localized_artist_name || 'Unknown Artist',
            url: r.tab_url,
            rating: typeof r.rating === 'number' && r.rating > 0 ? Math.round(r.rating * 10) / 10 : null,
            votes: typeof r.votes === 'number' ? r.votes : null,
            key: r.tonality_name || null,
            capo: null,
            version: typeof r.version === 'number' ? r.version : null
        }));
}

export async function fetchChart(url, signal) {
    const res = await fetchWithTimeout(url, { signal }, undefined, 'ug');
    const data = await extractJsStore(res);
    const pageData = data?.store?.page?.data || {};
    const tab = pageData.tab || {};
    const meta = pageData.tab_view?.meta || {};
    const rawContent = pageData.tab_view?.wiki_tab?.content;

    if (!rawContent) {
        throw new Error('No chord content found on Ultimate Guitar page');
    }

    const chords = normalizeUgContent(rawContent);
    if (!chords) {
        throw new Error('No chord content extracted from Ultimate Guitar page');
    }

    const capoVal = typeof meta.capo === 'number' ? meta.capo : meta.capo ? parseInt(meta.capo, 10) : null;

    return {
        source: 'ug',
        title: tab.song_name || 'Unknown Title',
        artist: tab.artist_name || '',
        key: meta.tonality || tab.tonality_name || null,
        capo: Number.isFinite(capoVal) ? capoVal : null,
        url,
        chords
    };
}
