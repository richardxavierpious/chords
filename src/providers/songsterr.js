import { appendChordWithSpace, drainStream, fetchWithTimeout, normalizeChordText } from './shared.js';

export async function search(query, signal) {
    const apiUrl = `https://www.songsterr.com/api/songs?pattern=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(apiUrl, { signal, headers: { Accept: 'application/json' } });
    const data = await res.json();
    if (!Array.isArray(data)) {
        throw new Error('Unexpected Songsterr response');
    }

    return data
        .filter(s => s && s.hasChords === true && s.songId)
        .slice(0, 15)
        .map(s => {
            const title = s.title || 'Unknown Title';
            const artist = s.artist || 'Unknown Artist';
            const slug = `${artist}-${title}`
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '');
            return {
                source: 'songsterr',
                title,
                artist,
                url: `https://www.songsterr.com/a/wsa/${slug}-chords-s${s.songId}`,
                rating: null,
                votes: null,
                key: null,
                capo: null,
                version: null
            };
        });
}

function parseMetaFromTitle(pageTitle) {
    const clean = (pageTitle || '').replace(/\s*\|\s*Songsterr.*$/i, '').trim();
    const match = clean.match(/^(.+?)\s+chords\s+by\s+(.+)$/i);
    if (match) {
        return { title: match[1].trim(), artist: match[2].trim() };
    }
    return { title: clean || null, artist: null };
}

export async function fetchChart(url, signal) {
    const res = await fetchWithTimeout(url, { signal });

    let pageTitle = '';
    let inChordsSection = false;
    let sectionDepth = 0;
    let currentH2 = null;
    let currentP = null;
    let currentBlock = null;
    let inText = false;
    let inNoise = false;
    const outputLines = [];

    function flushParagraph(p) {
        if (!p || p.blocks.length === 0) return;

        if (p.isPlainLine) {
            const chords = p.blocks.map(b => b.chord).filter(Boolean);
            if (chords.length > 0) {
                outputLines.push(chords.join('  '));
            }
            return;
        }

        let chordLine = '';
        let lyricLine = '';
        for (const b of p.blocks) {
            const lyricText = b.text || b.noise || '';
            if (b.chord) {
                chordLine = appendChordWithSpace(chordLine, b.chord, lyricLine.length);
            }
            lyricLine += lyricText;
        }

        chordLine = chordLine.trimEnd();
        lyricLine = lyricLine.trimEnd();
        if (chordLine) outputLines.push(chordLine);
        if (lyricLine) outputLines.push(lyricLine);
    }

    const rewriter = new HTMLRewriter()
        .on('title', {
            text(chunk) {
                pageTitle += chunk.text;
            }
        })
        .on('#chords, section[role="main"]', {
            element(el) {
                if (inChordsSection) {
                    sectionDepth++;
                    return;
                }
                inChordsSection = true;
                sectionDepth = 1;
                el.onEndTag(() => {
                    sectionDepth--;
                    if (sectionDepth <= 0) {
                        inChordsSection = false;
                        sectionDepth = 0;
                    }
                });
            }
        })
        .on('h2', {
            element(el) {
                if (!inChordsSection) return;
                currentH2 = '';
                el.onEndTag(() => {
                    const sectionName = (currentH2 || '').trim();
                    if (sectionName) {
                        if (outputLines.length > 0) outputLines.push('');
                        outputLines.push(`[${sectionName}]`);
                    }
                    currentH2 = null;
                });
            },
            text(chunk) {
                if (currentH2 !== null) currentH2 += chunk.text;
            }
        })
        .on('p', {
            element(el) {
                if (!inChordsSection) return;
                const cls = el.getAttribute('class') || '';
                const p = { isPlainLine: cls.includes('plainLine'), blocks: [] };
                currentP = p;
                el.onEndTag(() => {
                    flushParagraph(p);
                    currentP = null;
                    currentBlock = null;
                });
            }
        })
        .on('[class*="block"]', {
            element(el) {
                if (!currentP) return;
                const block = { chord: null, text: '', noise: '' };
                currentP.blocks.push(block);
                currentBlock = block;
                el.onEndTag(() => {
                    if (currentBlock === block) currentBlock = null;
                });
            }
        })
        .on('[data-chord]', {
            element(el) {
                if (!currentBlock) return;
                const chord = (el.getAttribute('data-chord') || '').trim();
                if (chord) currentBlock.chord = chord;
            }
        })
        .on('[class*="text"]', {
            element(el) {
                if (!currentBlock) return;
                inText = true;
                el.onEndTag(() => {
                    inText = false;
                });
            },
            text(chunk) {
                if (currentBlock && inText) currentBlock.text += chunk.text;
            }
        })
        .on('[class*="noise"]', {
            element(el) {
                if (!currentBlock) return;
                inNoise = true;
                el.onEndTag(() => {
                    inNoise = false;
                });
            },
            text(chunk) {
                if (currentBlock && inNoise) currentBlock.noise += chunk.text;
            }
        });

    await drainStream(rewriter.transform(res));

    const chords = normalizeChordText(outputLines.join('\n'));
    if (!chords) {
        throw new Error('Could not extract chords from Songsterr page');
    }

    const meta = parseMetaFromTitle(pageTitle);
    return {
        source: 'songsterr',
        title: meta.title || 'Unknown Title',
        artist: meta.artist || '',
        key: null,
        capo: null,
        url,
        chords
    };
}

