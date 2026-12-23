import { BlockedError, CHALLENGE_RE, drainStream, fetchWithTimeout, normalizeChordText } from './shared.js';

function parseSolrResponse(text) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
        throw new Error('Unexpected Cifra Club search response');
    }
    return JSON.parse(text.slice(start, end + 1));
}

function parseCapo(text) {
    const m = (text || '').match(/\d+/);
    if (!m) return null;
    const num = parseInt(m[0], 10);
    return Number.isFinite(num) && num > 0 ? num : null;
}

export async function search(query, signal) {
    const apiUrl = `https://solr.sscdn.co/cc/h2/?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(apiUrl, { signal, headers: { Accept: 'application/json,text/plain,*/*' } }, undefined, 'cifraclub');
    const text = await res.text();
    const data = parseSolrResponse(text);
    const docs = data?.response?.docs;
    if (!Array.isArray(docs)) {
        return [];
    }

    return docs
        .filter(d => d && d.t === '2' && d.d && d.u)
        .slice(0, 15)
        .map(d => ({
            source: 'cifraclub',
            title: d.m || 'Unknown Title',
            artist: d.a || 'Unknown Artist',
            url: `https://www.cifraclub.com.br/${d.d}/${d.u}/`,
            rating: null,
            votes: null,
            key: null,
            capo: null,
            version: null
        }));
}

export async function fetchChart(url, signal) {
    const res = await fetchWithTimeout(url, { signal }, undefined, 'cifraclub');

    let pageTitle = '';
    let sawChallenge = false;
    let challengeProbe = '';
    let ldJsonBuf = '';
    let inLdJson = false;
    let ldTitle = null;
    let ldArtist = null;

    let keyText = '';
    let inKey = false;
    let capoText = '';
    let inCapo = false;

    let capturedModern = false;
    let activePre = null;
    let modernBuffer = '';
    let fallbackBuffer = '';
    let inChord = false;
    let prevEndedWithChord = false;

    function appendPreText(chunk) {
        if (!activePre) return;
        const clean = chunk.replace(/\u200b/g, '');
        if (!clean) return;
        if (!inChord && /\S/.test(clean)) {
            prevEndedWithChord = false;
        }
        if (activePre === 'modern') {
            modernBuffer += clean;
        } else {
            fallbackBuffer += clean;
        }
    }

    function getActiveBuffer() {
        return activePre === 'modern' ? modernBuffer : fallbackBuffer;
    }

    function setActiveBuffer(val) {
        if (activePre === 'modern') {
            modernBuffer = val;
        } else {
            fallbackBuffer = val;
        }
    }

    const rewriter = new HTMLRewriter()
        .on('title', {
            text(chunk) {
                pageTitle += chunk.text;
                if (!sawChallenge && CHALLENGE_RE.test(pageTitle)) sawChallenge = true;
            }
        })
        .on('script', {
            text(chunk) {
                if (!sawChallenge && challengeProbe.length < 4096) {
                    challengeProbe += chunk.text;
                    if (CHALLENGE_RE.test(challengeProbe)) sawChallenge = true;
                }
            }
        })
        .on('script[type="application/ld+json"]', {
            element(el) {
                inLdJson = true;
                ldJsonBuf = '';
                el.onEndTag(() => {
                    inLdJson = false;
                    try {
                        const parsed = JSON.parse(ldJsonBuf);
                        const types = Array.isArray(parsed['@type']) ? parsed['@type'] : [parsed['@type']];
                        if (types.includes('MusicRecording')) {
                            if (parsed.name) ldTitle = String(parsed.name).trim();
                            if (parsed.byArtist?.name) ldArtist = String(parsed.byArtist.name).trim();
                        }
                    } catch {
                        // Ignore malformed JSON-LD blocks
                    }
                    ldJsonBuf = '';
                });
            },
            text(chunk) {
                if (inLdJson) ldJsonBuf += chunk.text;
            }
        })
        .on('#cifra_tom a, button[data-anchor="--chord-tone"]', {
            element(el) {
                if (keyText.trim()) return;
                inKey = true;
                el.onEndTag(() => {
                    inKey = false;
                });
            },
            text(chunk) {
                if (inKey) keyText += chunk.text;
            }
        })
        .on('#cifra_capo a, button[data-anchor="--chord-capo"]', {
            element(el) {
                if (capoText.trim()) return;
                inCapo = true;
                el.onEndTag(() => {
                    inCapo = false;
                });
            },
            text(chunk) {
                if (inCapo) capoText += chunk.text;
            }
        })
        .on('pre', {
            element(el) {
                const isModern = el.getAttribute('data-chord-content') === 'true';
                if (isModern && !capturedModern) {
                    capturedModern = true;
                    activePre = 'modern';
                    modernBuffer = '';
                    prevEndedWithChord = false;
                } else if (!capturedModern && !fallbackBuffer) {
                    activePre = 'fallback';
                    prevEndedWithChord = false;
                } else {
                    return;
                }
                el.onEndTag(() => {
                    activePre = null;
                    inChord = false;
                    prevEndedWithChord = false;
                });
            },
            text(chunk) {
                if (activePre) appendPreText(chunk.text);
            }
        })
        .on('pre div', {
            element(el) {
                if (!activePre) return;
                el.onEndTag(() => {
                    if (!activePre) return;
                    const buf = getActiveBuffer();
                    if (buf && !buf.endsWith('\n')) {
                        setActiveBuffer(buf + '\n');
                    }
                    prevEndedWithChord = false;
                });
            }
        })
        .on('pre b', {
            element(el) {
                if (!activePre) return;
                const buf = getActiveBuffer();
                if (prevEndedWithChord && buf.length > 0 && !/\s$/.test(buf)) {
                    setActiveBuffer(buf + ' ');
                }
                inChord = true;
                el.onEndTag(() => {
                    inChord = false;
                    prevEndedWithChord = true;
                });
            }
        });

    await drainStream(rewriter.transform(res));

    const rawChords = modernBuffer || fallbackBuffer;
    const chords = normalizeChordText(rawChords);
    if (!chords) {
        if (sawChallenge) {
            throw new BlockedError('cifraclub', 'Cifra Club returned a bot challenge page');
        }
        throw new Error('Could not extract chords from Cifra Club page');
    }

    let title = ldTitle;
    let artist = ldArtist || '';
    if (!title && pageTitle) {
        const parts = pageTitle
            .replace(/\s*-\s*Cifra Club.*$/i, '')
            .split(' - ')
            .map(s => s.trim())
            .filter(Boolean);
        if (parts.length >= 2) {
            title = parts[0];
            artist = artist || parts.slice(1).join(' - ');
        } else if (parts.length === 1) {
            title = parts[0];
        }
    }
    if (title && artist && title.toLowerCase().startsWith(`${artist.toLowerCase()} - `)) {
        title = title.slice(artist.length + 3).trim();
    }

    return {
        source: 'cifraclub',
        title: title || 'Unknown Title',
        artist,
        key: keyText.trim() || null,
        capo: parseCapo(capoText),
        url,
        chords
    };
}

