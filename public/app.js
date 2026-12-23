// Register Service Worker
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js')
            .then(registration => console.log('SW registered'))
            .catch(err => console.log('SW failed: ', err));
    });
}

// State
let songs = [];
let setlists = [];
let currentView = 'list';
let currentTranspose = 0;
let activeSetlistId = null; // When viewing a setlist detail or playing through it
let currentSongIndex = -1; // Index of the current song within the active setlist
let finderAbortController = null; // For cancelling in-flight searches
let pasteContext = null; // Fallback { title, artist, fromFinder } for Paste & Clean modal
const finderChartCache = new Map(); // Cache fetched charts by "source:url"

const BOOKMARKLET_ORIGIN = 'https://chords.richardpious369.workers.dev';
const SOURCE_LABELS = {
    songsterr: 'Songsterr',
    ug: 'Ultimate Guitar',
    cifraclub: 'Cifra Club'
};

const storageKeySongs = 'chordTracker_songs';
const storageKeySetlists = 'chordTracker_setlists';

// Music Constants
const notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const flatNotes = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

// DOM Elements
const views = {
    list: document.getElementById('view-list'),
    editor: document.getElementById('view-editor'),
    viewer: document.getElementById('view-viewer'),
    setlistDetail: document.getElementById('view-setlist-detail'),
    setlistSelector: document.getElementById('view-setlist-selector'),
    finder: document.getElementById('view-finder')
};

const headerElements = {
    title: document.getElementById('viewTitle'),
    backBtn: document.getElementById('backBtn'),
    addBtn: document.getElementById('addSongBtn'),
    addSongsToSetlistHeaderBtn: document.getElementById('addSongsToSetlistHeaderBtn'),
    saveBtn: document.getElementById('saveSongBtn'),
    editBtn: document.getElementById('editSongBtn')
};

const listElements = {
    tabSongsBtn: document.getElementById('tabSongsBtn'),
    tabSetlistsBtn: document.getElementById('tabSetlistsBtn'),
    songsTabContent: document.getElementById('songsTabContent'),
    setlistsTabContent: document.getElementById('setlistsTabContent'),
    
    songList: document.getElementById('songList'),
    emptyState: document.getElementById('emptyState'),
    searchInput: document.getElementById('searchInput'),
    exportBtn: document.getElementById('exportBtn'),
    importBtn: document.getElementById('importBtn'),
    importFile: document.getElementById('importFile'),

    createSetlistBtn: document.getElementById('createSetlistBtn'),
    setlistList: document.getElementById('setlistList'),
    emptySetlistState: document.getElementById('emptySetlistState')
};

const setlistDetailElements = {
    title: document.getElementById('setlistDetailTitle'),
    count: document.getElementById('setlistDetailCount'),
    list: document.getElementById('setlistDetailList'),
    emptyState: document.getElementById('emptySetlistDetailState')
};

const setlistSelectorElements = {
    list: document.getElementById('selectorList')
};

const editorElements = {
    id: document.getElementById('editSongId'),
    title: document.getElementById('editTitle'),
    artist: document.getElementById('editArtist'),
    chords: document.getElementById('editChords'),
    actions: document.getElementById('editorActions'),
    deleteBtn: document.getElementById('deleteSongBtn'),
    pasteCleanBtn: document.getElementById('editorPasteCleanBtn')
};

const viewerElements = {
    title: document.getElementById('viewerTitle'),
    artist: document.getElementById('viewerArtist'),
    chords: document.getElementById('viewerChords'),
    transposeUpBtn: document.getElementById('transposeUpBtn'),
    transposeDownBtn: document.getElementById('transposeDownBtn'),
    transposeLabel: document.getElementById('transposeLabel')
};

const finderElements = {
    form: document.getElementById('finderForm'),
    input: document.getElementById('finderInput'),
    pasteCleanBtn: document.getElementById('finderPasteCleanBtn'),
    launchUgLink: document.getElementById('launchUgLink'),
    launchSongsterrLink: document.getElementById('launchSongsterrLink'),
    bookmarkletLink: document.getElementById('bookmarkletLink'),
    copyBookmarkletBtn: document.getElementById('copyBookmarkletBtn'),
    errors: document.getElementById('finderErrors'),
    loading: document.getElementById('finderLoading'),
    results: document.getElementById('finderResults'),
    empty: document.getElementById('finderEmpty'),
    emptyTitle: document.getElementById('finderEmptyTitle'),
    emptyText: document.getElementById('finderEmptyText')
};

const pasteModalElements = {
    overlay: document.getElementById('pasteModal'),
    textarea: document.getElementById('pasteTextarea'),
    cleanImportBtn: document.getElementById('cleanImportBtn'),
    cancelBtn: document.getElementById('cancelPasteBtn')
};

const actionSheetElements = {
    overlay: document.getElementById('addSongSheet'),
    addManuallyBtn: document.getElementById('addManuallyBtn'),
    findChordsBtn: document.getElementById('findChordsBtn'),
    cancelBtn: document.getElementById('cancelSheetBtn')
};

// Initialize
async function init() {
    localforage.config({ name: 'ChordTracker', storeName: 'songs' });
    await loadData();
    const initialHash = location.hash;
    history.replaceState({ view: 'list', id: null, activeSetlist: null }, '', location.pathname + location.search);

    window.addEventListener('popstate', (e) => {
        if (e.state) {
            activeSetlistId = e.state.activeSetlist || null;
            doNavigateTo(e.state.view, e.state.id);
        } else {
            doNavigateTo('list');
        }
    });

    renderSongs();
    renderSetlists();
    setupEventListeners();
    setupBookmarklet();
    updateLaunchLinks('');
    handleImportHash(initialHash);
}

async function loadData() {
    try {
        const storedSongs = await localforage.getItem(storageKeySongs);
        if (storedSongs) songs = storedSongs;
        
        const storedSetlists = await localforage.getItem(storageKeySetlists);
        if (storedSetlists) setlists = storedSetlists;
    } catch (err) { console.error('Error loading:', err); }
}

async function saveData() {
    try {
        await localforage.setItem(storageKeySongs, songs);
        await localforage.setItem(storageKeySetlists, setlists);
    } catch (err) { console.error('Error saving:', err); }
}

// Navigation
function doNavigateTo(view, dataId = null) {
    Object.values(views).forEach(v => v.classList.remove('active', 'hidden'));
    
    setTimeout(() => {
        Object.values(views).forEach(v => {
            if (v !== views[view]) v.classList.add('hidden');
        });
    }, 300);

    views[view].classList.remove('hidden');
    void views[view].offsetWidth; // trigger reflow
    views[view].classList.add('active');

    currentView = view;
    updateHeader(view, dataId);
}

function navigateTo(view, dataId = null, replace = false) {
    if (replace) {
        history.replaceState({ view, id: dataId, activeSetlist: activeSetlistId }, '', '');
    } else {
        history.pushState({ view, id: dataId, activeSetlist: activeSetlistId }, '', '');
    }
    doNavigateTo(view, dataId);
}

function updateHeader(view, dataId) {
    headerElements.backBtn.classList.add('hidden');
    headerElements.addBtn.classList.add('hidden');
    headerElements.addSongsToSetlistHeaderBtn.classList.add('hidden');
    headerElements.saveBtn.classList.add('hidden');
    headerElements.editBtn.classList.add('hidden');

    if (view === 'list') {
        headerElements.title.textContent = 'My Songs';
        headerElements.addBtn.classList.remove('hidden');
        renderSongs(); 
        renderSetlists();
    } else if (view === 'editor') {
        headerElements.title.textContent = dataId ? 'Edit Song' : 'New Song';
        headerElements.backBtn.classList.remove('hidden');
        headerElements.saveBtn.classList.remove('hidden');
    } else if (view === 'viewer') {
        const song = songs.find(s => s.id === dataId);
        headerElements.title.textContent = song ? song.title : 'Song';
        headerElements.backBtn.classList.remove('hidden');
        headerElements.editBtn.classList.remove('hidden');
        headerElements.editBtn.dataset.id = dataId;
    } else if (view === 'setlistDetail') {
        headerElements.title.textContent = 'Setlist';
        headerElements.backBtn.classList.remove('hidden');
        headerElements.addSongsToSetlistHeaderBtn.classList.remove('hidden');
        renderSetlistDetail(dataId);
    } else if (view === 'setlistSelector') {
        headerElements.title.textContent = 'Select Songs';
        headerElements.backBtn.classList.remove('hidden');
        renderSetlistSelector(dataId);
    } else if (view === 'finder') {
        headerElements.title.textContent = 'Find Chords';
        headerElements.backBtn.classList.remove('hidden');
    }
}

// Renderers
function renderSongs(searchQuery = '') {
    listElements.songList.innerHTML = '';
    const filtered = songs.filter(song => {
        const q = searchQuery.toLowerCase();
        return song.title.toLowerCase().includes(q) || (song.artist && song.artist.toLowerCase().includes(q));
    });

    if (filtered.length === 0) {
        if (searchQuery === '' && songs.length === 0) {
            listElements.emptyState.classList.remove('hidden');
        } else {
            listElements.emptyState.classList.add('hidden');
            listElements.songList.innerHTML = '<p style="text-align:center; color:var(--text-secondary); margin-top: 20px;">No matches found.</p>';
        }
        return;
    }

    listElements.emptyState.classList.add('hidden');
    filtered.sort((a, b) => a.title.localeCompare(b.title));

    filtered.forEach(song => {
        const el = document.createElement('div');
        el.className = 'song-item';
        el.innerHTML = `
            <div class="song-item-title">${escapeHTML(song.title)}</div>
            ${song.artist ? `<div class="song-item-artist">${escapeHTML(song.artist)}</div>` : ''}
        `;
        let pressTimer;
        let isLongPress = false;
        
        el.addEventListener('touchstart', (e) => {
            isLongPress = false;
            pressTimer = setTimeout(() => {
                isLongPress = true;
                if (confirm('Delete song "' + song.title + '"?')) {
                    songs = songs.filter(s => s.id !== song.id);
                    setlists.forEach(sl => {
                        sl.songIds = sl.songIds.filter(sid => sid !== song.id);
                    });
                    saveData().then(() => renderSongs());
                }
            }, 800);
        }, {passive: true});
        
        const clearTimer = () => { if (pressTimer) clearTimeout(pressTimer); };
        el.addEventListener('touchend', clearTimer, {passive: true});
        el.addEventListener('touchcancel', clearTimer, {passive: true});
        el.addEventListener('touchmove', clearTimer, {passive: true});

        el.addEventListener('click', () => {
            if (isLongPress) return;
            activeSetlistId = null; // Normal play
            openViewer(song.id);
        });
        listElements.songList.appendChild(el);
    });
}

function renderSetlists() {
    listElements.setlistList.innerHTML = '';
    if (setlists.length === 0) {
        listElements.emptySetlistState.classList.remove('hidden');
        return;
    }
    
    listElements.emptySetlistState.classList.add('hidden');
    setlists.forEach(sl => {
        const el = document.createElement('div');
        el.className = 'song-item';
        el.innerHTML = `
            <div class="song-item-title">${escapeHTML(sl.name)}</div>
            <div class="song-item-artist">${sl.songIds.length} songs</div>
        `;
        let pressTimer;
        let isLongPress = false;

        el.addEventListener('touchstart', (e) => {
            isLongPress = false;
            pressTimer = setTimeout(() => {
                isLongPress = true;
                if (confirm('Delete setlist "' + sl.name + '"?')) {
                    setlists = setlists.filter(s => s.id !== sl.id);
                    saveData().then(() => renderSetlists());
                }
            }, 800);
        }, {passive: true});
        
        const clearTimer = () => { if (pressTimer) clearTimeout(pressTimer); };
        el.addEventListener('touchend', clearTimer, {passive: true});
        el.addEventListener('touchcancel', clearTimer, {passive: true});
        el.addEventListener('touchmove', clearTimer, {passive: true});

        el.addEventListener('click', () => {
            if (isLongPress) return;
            activeSetlistId = sl.id;
            navigateTo('setlistDetail', sl.id);
        });
        listElements.setlistList.appendChild(el);
    });
}

function renderSetlistDetail(setId) {
    const sl = setlists.find(s => s.id === setId);
    if (!sl) return navigateTo('list');

    setlistDetailElements.title.textContent = sl.name;
    setlistDetailElements.count.textContent = `${sl.songIds.length} songs`;
    
    setlistDetailElements.list.innerHTML = '';
    
    if (sl.songIds.length === 0) {
        setlistDetailElements.emptyState.classList.remove('hidden');
    } else {
        setlistDetailElements.emptyState.classList.add('hidden');
        sl.songIds.forEach((songId, index) => {
            const song = songs.find(s => s.id === songId);
            if (!song) return; // Song was deleted

            const el = document.createElement('div');
            el.className = 'song-item';
            el.innerHTML = `
                <div class="song-item-title">${index + 1}. ${escapeHTML(song.title)}</div>
                ${song.artist ? `<div class="song-item-artist">${escapeHTML(song.artist)}</div>` : ''}
            `;
            el.addEventListener('click', () => {
                currentSongIndex = index;
                openViewer(song.id);
            });
            setlistDetailElements.list.appendChild(el);
        });
    }
}

function renderSetlistSelector(setId) {
    const sl = setlists.find(s => s.id === setId);
    if (!sl) return;

    setlistSelectorElements.list.innerHTML = '';
    const sortedSongs = [...songs].sort((a, b) => a.title.localeCompare(b.title));
    
    sortedSongs.forEach(song => {
        const isSelected = sl.songIds.includes(song.id);
        const el = document.createElement('div');
        el.className = `song-item ${isSelected ? 'selected' : ''}`;
        el.innerHTML = `
            <div class="song-item-title">${escapeHTML(song.title)}</div>
            ${song.artist ? `<div class="song-item-artist">${escapeHTML(song.artist)}</div>` : ''}
        `;
        
        el.addEventListener('click', async () => {
            if (sl.songIds.includes(song.id)) {
                sl.songIds = sl.songIds.filter(id => id !== song.id);
                el.classList.remove('selected');
            } else {
                sl.songIds.push(song.id);
                el.classList.add('selected');
            }
            await saveData();
        });
        setlistSelectorElements.list.appendChild(el);
    });
}

function openViewer(id, replace = false) {
    const song = songs.find(s => s.id === id);
    if (!song) return;
    
    currentTranspose = 0;
    viewerElements.title.textContent = song.title;
    viewerElements.artist.textContent = song.artist || '';
    
    // Add Setlist context if applicable
    if (activeSetlistId) {
        const sl = setlists.find(s => s.id === activeSetlistId);
        if (sl) {
            viewerElements.artist.textContent = `${song.artist || 'Unknown'}  •  ${currentSongIndex + 1}/${sl.songIds.length} in ${sl.name}`;
        }
    }

    viewerElements.transposeLabel.textContent = "0";
    viewerElements.chords.innerHTML = transposeChords(song.chords, 0);
    
    navigateTo('viewer', id, replace);
}

function openEditor(id = null) {
    if (id) {
        const song = songs.find(s => s.id === id);
        if (song) {
            editorElements.id.value = song.id;
            editorElements.title.value = song.title;
            editorElements.artist.value = song.artist || '';
            editorElements.chords.value = song.chords;
            editorElements.actions.classList.remove('hidden');
        }
    } else {
        editorElements.id.value = '';
        editorElements.title.value = '';
        editorElements.artist.value = '';
        editorElements.chords.value = '';
        editorElements.actions.classList.add('hidden');
    }
    navigateTo('editor', id);
}

// Swipe Logic for Viewer
let touchStartX = 0;
let touchEndX = 0;

function handleSwipe() {
    if (currentView !== 'viewer' || !activeSetlistId) return;
    const sl = setlists.find(s => s.id === activeSetlistId);
    if (!sl) return;

    const swipeThreshold = 50;
    if (touchEndX < touchStartX - swipeThreshold) {
        // Swiped left -> Next Song
        if (currentSongIndex < sl.songIds.length - 1) {
            currentSongIndex++;
            openViewer(sl.songIds[currentSongIndex], true);
        }
    }
    if (touchEndX > touchStartX + swipeThreshold) {
        // Swiped right -> Previous Song
        if (currentSongIndex > 0) {
            currentSongIndex--;
            openViewer(sl.songIds[currentSongIndex], true);
        }
    }
}

// Event Listeners
function setupEventListeners() {
    // Tabs
    listElements.tabSongsBtn.addEventListener('click', () => {
        listElements.tabSongsBtn.style.background = 'var(--bg-surface-elevated)';
        listElements.tabSongsBtn.style.color = 'var(--text-primary)';
        listElements.tabSetlistsBtn.style.background = 'transparent';
        listElements.tabSetlistsBtn.style.color = 'var(--text-secondary)';
        
        listElements.songsTabContent.classList.remove('hidden');
        listElements.setlistsTabContent.classList.add('hidden');
    });

    listElements.tabSetlistsBtn.addEventListener('click', () => {
        listElements.tabSetlistsBtn.style.background = 'var(--bg-surface-elevated)';
        listElements.tabSetlistsBtn.style.color = 'var(--text-primary)';
        listElements.tabSongsBtn.style.background = 'transparent';
        listElements.tabSongsBtn.style.color = 'var(--text-secondary)';
        
        listElements.setlistsTabContent.classList.remove('hidden');
        listElements.songsTabContent.classList.add('hidden');
    });

    // Header Actions
    headerElements.addBtn.addEventListener('click', () => showActionSheet());
    headerElements.backBtn.addEventListener('click', () => {
        history.back();
    });
    headerElements.saveBtn.addEventListener('click', async () => {
        const id = editorElements.id.value;
        const title = editorElements.title.value.trim();
        const artist = editorElements.artist.value.trim();
        const chords = editorElements.chords.value.trim();
        if (!title) return alert('Title is required!');

        const songData = { id: id || Date.now().toString(), title, artist, chords, updatedAt: Date.now() };
        if (id) {
            const index = songs.findIndex(s => s.id === id);
            if (index !== -1) songs[index] = songData;
        } else {
            songs.push(songData);
        }
        await saveData();
        openViewer(songData.id, true);
    });

    headerElements.editBtn.addEventListener('click', (e) => {
        openEditor(e.currentTarget.dataset.id);
    });

    // Editor Actions
    editorElements.deleteBtn.addEventListener('click', async () => {
        const id = editorElements.id.value;
        if (!id) return;
        if (confirm('Are you sure you want to delete this song?')) {
            songs = songs.filter(s => s.id !== id);
            // Also remove from all setlists
            setlists.forEach(sl => {
                sl.songIds = sl.songIds.filter(sid => sid !== id);
            });
            await saveData();
            navigateTo('list', null, true);
        }
    });

    // Viewer Actions
    viewerElements.transposeUpBtn.addEventListener('click', () => updateTranspose(1));
    viewerElements.transposeDownBtn.addEventListener('click', () => updateTranspose(-1));

    document.addEventListener('touchstart', e => { touchStartX = e.changedTouches[0].screenX; }, {passive: true});
    document.addEventListener('touchend', e => {
        touchEndX = e.changedTouches[0].screenX;
        handleSwipe();
    }, {passive: true});

    // Setlist Actions
    listElements.createSetlistBtn.addEventListener('click', async () => {
        const name = prompt("Enter setlist name:");
        if (name && name.trim()) {
            const newSetlist = {
                id: 'set_' + Date.now(),
                name: name.trim(),
                songIds: []
            };
            setlists.push(newSetlist);
            await saveData();
            activeSetlistId = newSetlist.id;
            navigateTo('setlistDetail', newSetlist.id);
        }
    });

    // Action Sheet
    actionSheetElements.addManuallyBtn.addEventListener('click', () => {
        hideActionSheet();
        openEditor();
    });
    actionSheetElements.findChordsBtn.addEventListener('click', () => {
        hideActionSheet();
        openFinder();
    });
    actionSheetElements.cancelBtn.addEventListener('click', () => hideActionSheet());
    actionSheetElements.overlay.addEventListener('click', (e) => {
        if (e.target === actionSheetElements.overlay) hideActionSheet();
    });

    // Chord Finder
    finderElements.form.addEventListener('submit', (e) => {
        e.preventDefault();
        const query = finderElements.input.value.trim();
        updateLaunchLinks(query);
        if (query) searchChords(query);
    });

    finderElements.input.addEventListener('input', (e) => {
        updateLaunchLinks(e.target.value.trim());
    });

    finderElements.pasteCleanBtn.addEventListener('click', () => {
        handlePasteAndClean({ fromFinder: true });
    });

    editorElements.pasteCleanBtn.addEventListener('click', () => {
        handlePasteAndClean({ fromFinder: false });
    });

    finderElements.copyBookmarkletBtn.addEventListener('click', async () => {
        const btn = finderElements.copyBookmarkletBtn;
        const originalHTML = btn.innerHTML;
        try {
            await navigator.clipboard.writeText(finderElements.bookmarkletLink.href);
            btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied';
        } catch {
            btn.innerHTML = '<i class="fa-solid fa-xmark"></i> Copy failed';
        }
        setTimeout(() => { btn.innerHTML = originalHTML; }, 1800);
    });

    // Paste & Clean Modal
    pasteModalElements.cancelBtn.addEventListener('click', closePasteModal);
    pasteModalElements.overlay.addEventListener('click', (e) => {
        if (e.target === pasteModalElements.overlay) closePasteModal();
    });
    pasteModalElements.cleanImportBtn.addEventListener('click', () => {
        const raw = pasteModalElements.textarea.value;
        if (applyPastedImport(raw, pasteContext || { fromFinder: currentView === 'finder' })) {
            closePasteModal();
        }
    });

    headerElements.addSongsToSetlistHeaderBtn.addEventListener('click', () => {
        navigateTo('setlistSelector', activeSetlistId);
    });

    // Search & Import/Export
    listElements.searchInput.addEventListener('input', (e) => renderSongs(e.target.value));

    listElements.exportBtn.addEventListener('click', () => {
        const backupData = { songs, setlists };
        const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'chordtracker_backup.json';
        a.click();
        URL.revokeObjectURL(url);
    });

    listElements.importBtn.addEventListener('click', () => listElements.importFile.click());
    listElements.importFile.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async (event) => {
            try {
                const data = JSON.parse(event.target.result);
                if (Array.isArray(data)) {
                    // Old format: just array of songs
                    importSongs(data);
                } else if (data.songs) {
                    // New format
                    importSongs(data.songs);
                    if (data.setlists) importSetlists(data.setlists);
                } else {
                    alert('Invalid file format.');
                }
                await saveData();
                renderSongs();
                renderSetlists();
                alert('Successfully imported!');
            } catch (err) { alert('Error parsing file.'); }
        };
        reader.readAsText(file);
        e.target.value = '';
    });
}

function importSongs(importedSongs) {
    const songMap = new Map(songs.map(s => [s.id, s]));
    importedSongs.forEach(s => {
        if (s.id && s.title) songMap.set(s.id, s);
    });
    songs = Array.from(songMap.values());
}
function importSetlists(importedSetlists) {
    const setMap = new Map(setlists.map(s => [s.id, s]));
    importedSetlists.forEach(s => {
        if (s.id && s.name) setMap.set(s.id, s);
    });
    setlists = Array.from(setMap.values());
}

function updateTranspose(amount) {
    currentTranspose += amount;
    const songId = headerElements.editBtn.dataset.id;
    const song = songs.find(s => s.id === songId);
    if (song) {
        viewerElements.transposeLabel.textContent = currentTranspose > 0 ? `+${currentTranspose}` : currentTranspose;
        viewerElements.chords.innerHTML = transposeChords(song.chords, currentTranspose);
    }
}

// Utils
function escapeHTML(str) {
    return str.replace(/[&<>'"]/g, tag => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[tag]));
}

function shiftNote(note, amount) {
    let noteArray = notes;
    let index = noteArray.indexOf(note);
    if (index === -1) {
        noteArray = flatNotes;
        index = noteArray.indexOf(note);
    }
    if (index === -1) return note; 
    let newIndex = (index + amount) % 12;
    if (newIndex < 0) newIndex += 12;
    return noteArray[newIndex];
}

const CHORD_TOKEN_RE = /^([A-G][#b]?)((?:maj|min|m|M|aug|dim|sus|add|alt)?(?:[0-9]{1,2})?(?:[#b](?:5|9|11|13)|\([#b0-9,+mMaAdDiInNsSuUgGtT/]+\)|(?:maj|min|m|M|aug|dim|sus|add)[0-9]*)*(?:°|ø|∆|\+)?)(?:\/([A-G][#b]?))?$/;
const CHORD_IGNORE_RE = /^(?:\|{1,2}|\/+|N\.C\.|NC|-+|\*+|\.+|~+|x\d+|\(\d+x\)|\(\s*\))$/i;

function isChordLine(line) {
    const stripped = line.replace(/\[[^\]]*\]/g, ' ').trim();
    if (!stripped) return false;

    const tokens = stripped.split(/\s+/);
    let chordCount = 0;
    let otherCount = 0;

    for (const raw of tokens) {
        const token = raw.replace(/^[([]+|[)\],.;:]+$/g, '');
        if (!token || CHORD_IGNORE_RE.test(raw) || CHORD_IGNORE_RE.test(token)) continue;
        if (CHORD_TOKEN_RE.test(token)) {
            chordCount++;
        } else {
            otherCount++;
        }
    }

    if (chordCount === 0) return false;
    return chordCount / (chordCount + otherCount) >= 0.7;
}

function transposeChordLine(line, amount) {
    return line
        .split(/(\[[^\]]*\])/)
        .map(part => {
            if (part.startsWith('[') && part.endsWith(']')) return part;
            return part.replace(/\S+/g, token => {
                const match = token.match(/^([(]*)(.*?)([),.;:]*)$/);
                if (!match) return token;
                const [, lead, core, trail] = match;
                const cm = core.match(CHORD_TOKEN_RE);
                if (!cm) return token;
                const [, root, quality, bass] = cm;
                const shiftedRoot = shiftNote(root, amount);
                const shiftedBass = bass ? '/' + shiftNote(bass, amount) : '';
                return lead + shiftedRoot + quality + shiftedBass + trail;
            });
        })
        .join('');
}

function transposeChords(text, amount) {
    const processed = (text || '')
        .split('\n')
        .map(line => (amount !== 0 && isChordLine(line) ? transposeChordLine(line, amount) : line))
        .join('\n');

    return escapeHTML(processed).replace(
        /\[([^\]]+)\]/g,
        '<span style="color: var(--text-secondary);">[$1]</span>'
    );
}

// Action Sheet
function showActionSheet() {
    actionSheetElements.overlay.classList.remove('hidden');
}

function hideActionSheet() {
    actionSheetElements.overlay.classList.add('hidden');
}

// Paste & Clean + Bookmarklet #import= Helpers
const PASTE_NOISE_EXACT = new Set([
    'transpose', 'autoscroll', 'auto scroll', 'auto-scroll', 'simplify', 'simplified',
    'scroll', 'strumming', 'strumming pattern', 'strumming patterns', 'print',
    'tonebridge', 'chords used', 'chords', 'diagrams', 'chord diagrams',
    'show diagrams', 'hide diagrams', 'left handed', 'left-handed',
    'tuning', 'difficulty', 'font size', 'edit', 'share', 'favorite', 'favorites',
    'add to playlist', 'save', 'download', 'pdf', 'report', 'official', 'pro',
    'backing track', 'play along', 'x', '×', '−', '+', 'clear', 'reset',
    'ok', 'cancel', 'close', 'copy', 'listen', 'watch', 'video', 'lesson',
    'video lesson', 'tab', 'tabs', 'bass', 'ukulele', 'piano', 'key', 'capo',
    'tom', 'capotraste', 'simplificar', 'rolagem', 'auto-rolagem', 'auto rolagem',
    'imprimir', 'afinação', 'afinacao', 'acordes', 'cifra', 'exibir', 'ocultar',
    'baixar', 'compartilhar', 'favoritar', 'corrigir', 'vídeo aula', 'video aula',
    'diagramas', 'velocidade', 'texto', 'tamanho', 'restaurar', 'copiar', 'ouvindo'
]);

const SECTION_KEYWORDS = /^(?:intro|introdu[çc][ãa]o|verse|verso|chorus|refr[ãa]o|pr[ée][- ]?refr[ãa]o|pre[- ]?chorus|post[- ]?chorus|bridge|ponte|outro|solo|interlude|interl[úu]dio|instrumental|primeira parte|segunda parte|terceira parte|parte|final|tag|hook|break|coda|fade ?out|ending|refrain)(?:\s+\d+)?$/i;

function isPasteNoiseLine(trimmed) {
    if (!trimmed) return false;
    if (/^(?:Key|Capo)\s*:\s*.+$/i.test(trimmed)) return false;

    const lower = trimmed.toLowerCase();
    if (PASTE_NOISE_EXACT.has(lower)) return true;
    if (/^[\s•·|—–\-_=*]+$/.test(trimmed)) return true;
    if (/^(?:tom|capotraste|afina[çc][ãa]o)\s*(?::.*)?$/i.test(trimmed)) return true;
    if (/^transpose\s*[-+0-9\s]*$/i.test(trimmed)) return true;
    if (/^[-+]\s*\d+(?:\s*st)?$/i.test(trimmed)) return true;
    if (/^\d+(?:[.,]\d+)?\s*(?:views|votes|favs|favorites|likes|acessos|exibi[çc][õo]es|\/\s*5|stars?)$/i.test(trimmed)) return true;
    if (/^\d+\s*(?:of|\/)\s*\d+$/i.test(trimmed)) return true;
    if (/^chords\s+used\s*:?$/i.test(trimmed)) return true;
    return false;
}

function normalizeSectionLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return line;

    // Bracketed section header only (do not touch "[Intro] Em7  G  D4")
    const bracketed = trimmed.match(/^\[([^\]]+)\]:?$/);
    if (bracketed) {
        return `[${bracketed[1].trim()}]`;
    }

    // Unbracketed header with trailing colon (e.g., "Verse 1:", "Refrão:")
    const withColon = trimmed.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9 -]{0,28}):$/);
    if (withColon) {
        const label = withColon[1].trim();
        if (!/^(?:key|capo)$/i.test(label) && SECTION_KEYWORDS.test(label)) {
            return `[${label}]`;
        }
    }

    // Known standalone section keyword on its own line (e.g., "Chorus", "Verse 1")
    if (SECTION_KEYWORDS.test(trimmed)) {
        return `[${trimmed}]`;
    }

    return line;
}

function cleanPastedChords(rawText) {
    if (!rawText || typeof rawText !== 'string') return '';

    const normalized = rawText
        .replace(/\u200b/g, '')
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n?/g, '\n')
        .replace(/\[\/?tab\]/g, '')
        .replace(/\[\/ch\]\[ch\]/g, '[/ch] [ch]')
        .replace(/\[\/?ch\]/g, '');

    const out = [];
    for (const rawLine of normalized.split('\n')) {
        const line = rawLine.trimEnd();
        const trimmed = line.trim();
        if (isPasteNoiseLine(trimmed)) continue;
        if (!trimmed) {
            out.push('');
            continue;
        }
        out.push(normalizeSectionLine(line));
    }

    return out
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/^\n+|\n+$/g, '');
}

function extractTitleArtistFromHeader(text) {
    const lines = text.split('\n');
    const firstIdx = lines.findIndex(l => l.trim().length > 0);
    if (firstIdx === -1) return null;
    const first = lines[firstIdx].trim();
    if (isChordLine(first) || /^\[/.test(first) || /^(?:key|capo)\s*:/i.test(first)) {
        return null;
    }
    const m = first.match(/^([^-\u2013\u2014]{1,80}?)\s+[-\u2013\u2014]\s+(.{1,80})$/);
    if (!m) return null;
    const rest = lines.slice(firstIdx + 1).join('\n').replace(/^\n+/, '');
    if (!rest) return null;
    return { title: m[1].trim(), artist: m[2].trim(), chords: rest };
}

function encodeImportPayload(payload) {
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeImportPayload(b64url) {
    if (!b64url || typeof b64url !== 'string') return null;
    let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
    }
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const data = JSON.parse(json);
    if (!data || typeof data !== 'object') return null;
    return {
        title: typeof data.title === 'string' ? data.title.trim() : '',
        artist: typeof data.artist === 'string' ? data.artist.trim() : '',
        chords: typeof data.chords === 'string' ? data.chords : ''
    };
}

function handleImportHash(hash) {
    if (!hash || !hash.startsWith('#import=')) return;
    const encoded = hash.slice('#import='.length).trim();
    try {
        const payload = decodeImportPayload(encoded);
        if (!payload || (!payload.chords && !payload.title)) return;
        const cleaned = cleanPastedChords(payload.chords);
        editorElements.id.value = '';
        editorElements.title.value = payload.title;
        editorElements.artist.value = payload.artist;
        editorElements.chords.value = cleaned;
        editorElements.actions.classList.add('hidden');
        navigateTo('editor', null);
    } catch (err) {
        console.warn('Invalid #import payload:', err);
    }
}

function buildBookmarkletCode() {
    const fn = function (origin) {
        var t = '', a = '', c = '';
        try {
            var js = document.querySelector('.js-store');
            if (js && js.getAttribute('data-content')) {
                var d = JSON.parse(js.getAttribute('data-content'));
                var pd = d && d.store && d.store.page && d.store.page.data || {};
                var tab = pd.tab || {};
                var raw = pd.tab_view && pd.tab_view.wiki_tab && pd.tab_view.wiki_tab.content;
                if (raw) {
                    t = tab.song_name || '';
                    a = tab.artist_name || '';
                    c = raw.replace(/\r\n?/g, '\n').replace(/\[\/?tab\]/g, '').replace(/\[\/ch\]\[ch\]/g, '[/ch] [ch]').replace(/\[\/?ch\]/g, '');
                }
            }
        } catch (e) {}
        if (!c) {
            var pre = document.querySelector('pre[data-chord-content]') || document.querySelector('pre');
            if (pre && /cifraclub/i.test(location.hostname)) {
                c = (pre.innerText || pre.textContent || '').replace(/\u200b/g, '');
                var lds = document.querySelectorAll('script[type="application/ld+json"]');
                for (var i = 0; i < lds.length; i++) {
                    try {
                        var ld = JSON.parse(lds[i].textContent || '{}');
                        var ty = Array.isArray(ld['@type']) ? ld['@type'] : [ld['@type']];
                        if (ty.indexOf('MusicRecording') !== -1) {
                            t = ld.name || t;
                            a = (ld.byArtist && ld.byArtist.name) || a;
                        }
                    } catch (e2) {}
                }
                if (!t) {
                    var pts = (document.title || '').replace(/\s*-\s*Cifra Club.*$/i, '').split(' - ');
                    t = (pts[0] || '').trim();
                    a = a || pts.slice(1).join(' - ').trim();
                }
                if (t && a && t.toLowerCase().indexOf(a.toLowerCase() + ' - ') === 0) {
                    t = t.slice(a.length + 3).trim();
                }
            }
        }
        if (!c) {
            c = String(window.getSelection() || '');
            t = t || document.title || '';
        }
        if (!c.trim()) {
            alert('No chords found on this page. Select some text and try again.');
            return;
        }
        var b = new TextEncoder().encode(JSON.stringify({ title: t, artist: a, chords: c }));
        var s = '';
        for (var j = 0; j < b.length; j++) s += String.fromCharCode(b[j]);
        var h = btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        window.open(origin + '/#import=' + h, '_blank');
    };
    return 'javascript:(' + fn.toString() + ')(' + JSON.stringify(BOOKMARKLET_ORIGIN) + ');';
}

function setupBookmarklet() {
    if (finderElements.bookmarkletLink) {
        finderElements.bookmarkletLink.href = buildBookmarkletCode();
    }
}

function openPasteModal() {
    pasteModalElements.textarea.value = '';
    pasteModalElements.overlay.classList.remove('hidden');
    setTimeout(() => pasteModalElements.textarea.focus(), 100);
}

function closePasteModal() {
    pasteModalElements.overlay.classList.add('hidden');
}

function applyPastedImport(rawText, ctx = {}) {
    let cleaned = cleanPastedChords(rawText);
    if (!cleaned) {
        alert('No chord content found to import.');
        return false;
    }

    const fromFinder = Boolean(ctx.fromFinder);
    if (fromFinder) {
        editorElements.id.value = '';
        editorElements.actions.classList.add('hidden');
    }

    let titleToSet = ctx.title || '';
    let artistToSet = ctx.artist || '';

    const editorTitleEmpty = fromFinder || !editorElements.title.value.trim();
    const editorArtistEmpty = fromFinder || !editorElements.artist.value.trim();

    if (fromFinder && !titleToSet && !artistToSet) {
        const header = extractTitleArtistFromHeader(cleaned);
        if (header) {
            titleToSet = header.title;
            artistToSet = header.artist;
            cleaned = header.chords;
        }
    }

    if (editorTitleEmpty && titleToSet) editorElements.title.value = titleToSet;
    else if (fromFinder && !titleToSet) editorElements.title.value = '';

    if (editorArtistEmpty && artistToSet) editorElements.artist.value = artistToSet;
    else if (fromFinder && !artistToSet) editorElements.artist.value = '';

    editorElements.chords.value = cleaned;

    if (currentView !== 'editor') {
        navigateTo('editor', null);
    }
    return true;
}

async function handlePasteAndClean(ctx = {}) {
    pasteContext = ctx;
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        try {
            const clipText = await navigator.clipboard.readText();
            if (clipText && clipText.trim()) {
                applyPastedImport(clipText, ctx);
                return;
            }
        } catch {
            // Clipboard permission denied or unavailable — fall back to modal
        }
    }
    openPasteModal();
}

function updateLaunchLinks(query) {
    const q = (query || '').trim();
    finderElements.launchUgLink.href = q
        ? `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(q)}`
        : 'https://www.ultimate-guitar.com/';
    finderElements.launchSongsterrLink.href = q
        ? `https://www.songsterr.com/?pattern=${encodeURIComponent(q)}`
        : 'https://www.songsterr.com/';
}

// Chord Finder
function openFinder() {
    finderElements.input.value = '';
    finderElements.results.innerHTML = '';
    finderElements.errors.classList.add('hidden');
    finderElements.errors.innerHTML = '';
    finderElements.loading.classList.add('hidden');
    finderElements.empty.classList.remove('hidden');
    finderElements.emptyTitle.textContent = 'Find chords for any song';
    finderElements.emptyText.textContent = 'Search Cifra Club above, launch Ultimate Guitar or Songsterr, or tap Paste & Clean.';
    updateLaunchLinks('');
    navigateTo('finder');
    setTimeout(() => finderElements.input.focus(), 350);
}

function formatVotes(votes) {
    if (votes >= 1000) return `${(votes / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(votes);
}

function buildMetaBadgesHTML(item) {
    const sourceLabel = SOURCE_LABELS[item.source] || item.source;
    const badges = [
        `<span class="meta-badge meta-badge-source-${escapeHTML(item.source)}">${escapeHTML(sourceLabel)}</span>`
    ];
    if (item.rating != null) {
        const votesText = item.votes != null ? ` (${formatVotes(item.votes)})` : '';
        badges.push(`<span class="meta-badge"><i class="fa-solid fa-star"></i> ${escapeHTML(String(item.rating))}${escapeHTML(votesText)}</span>`);
    }
    if (item.key) {
        badges.push(`<span class="meta-badge">Key ${escapeHTML(item.key)}</span>`);
    }
    if (item.capo != null) {
        badges.push(`<span class="meta-badge">Capo ${escapeHTML(String(item.capo))}</span>`);
    }
    if (item.version != null) {
        badges.push(`<span class="meta-badge">v${escapeHTML(String(item.version))}</span>`);
    }
    return badges.join('');
}

function renderFinderPartialErrors(errors) {
    const entries = Object.entries(errors || {});
    if (entries.length === 0) {
        finderElements.errors.classList.add('hidden');
        finderElements.errors.innerHTML = '';
        return;
    }
    const details = entries
        .map(([src, msg]) => `${escapeHTML(SOURCE_LABELS[src] || src)}: ${escapeHTML(String(msg))}`)
        .join(' · ');
    finderElements.errors.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i><span>Some sources failed — ${details}</span>`;
    finderElements.errors.classList.remove('hidden');
}

async function fetchChordChart(source, url) {
    const cacheKey = `${source}:${url}`;
    if (finderChartCache.has(cacheKey)) {
        return finderChartCache.get(cacheKey);
    }
    const res = await fetch(`/api/fetch?source=${encodeURIComponent(source)}&url=${encodeURIComponent(url)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.error || `HTTP ${res.status}`);
        err.blocked = Boolean(data.blocked) || res.status === 502;
        err.status = res.status;
        throw err;
    }
    finderChartCache.set(cacheKey, data);
    return data;
}

function renderBlockedDrawer(drawer, { title, artist, url, message }) {
    drawer.innerHTML = `
        <div class="finder-blocked-box">
            <span>${escapeHTML(message || 'This source blocked automated fetching. Open it directly, then copy and paste.')}</span>
            <div class="finder-blocked-actions">
                <a class="finder-btn finder-btn-primary" href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">
                    Open Source <i class="fa-solid fa-arrow-up-right-from-square"></i>
                </a>
                <button type="button" class="finder-btn finder-btn-secondary finder-blocked-paste-btn">
                    <i class="fa-solid fa-paste"></i> Paste &amp; Clean
                </button>
            </div>
        </div>
    `;
    drawer.classList.remove('hidden');
    drawer.querySelector('.finder-blocked-paste-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        handlePasteAndClean({ title, artist, fromFinder: true });
    });
}

async function searchChords(query) {
    // Cancel any previous in-flight search
    if (finderAbortController) finderAbortController.abort();
    finderAbortController = new AbortController();

    updateLaunchLinks(query);

    // Show loading, hide others
    finderElements.loading.classList.remove('hidden');
    finderElements.results.innerHTML = '';
    finderElements.errors.classList.add('hidden');
    finderElements.empty.classList.add('hidden');

    try {
        const response = await fetch(
            `/api/search?q=${encodeURIComponent(query)}&sources=cifraclub`,
            { signal: finderAbortController.signal }
        );

        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);

        finderElements.loading.classList.add('hidden');

        const results = Array.isArray(data.results) ? data.results : [];
        const errors = data.errors || {};

        if (results.length === 0) {
            if (Object.keys(errors).length > 0) {
                const msg = Object.entries(errors)
                    .map(([src, err]) => `${SOURCE_LABELS[src] || src}: ${err}`)
                    .join(' · ');
                renderFinderError('Search failed', msg);
            } else {
                renderFinderError('No Cifra Club results found', `Try searching Ultimate Guitar or Songsterr above for "${escapeHTML(query)}".`);
            }
            return;
        }

        renderFinderPartialErrors(errors);
        renderFinderResults(results, query);
    } catch (err) {
        finderElements.loading.classList.add('hidden');
        if (err.name === 'AbortError') return; // User cancelled, ignore

        console.error('Chord finder error:', err);
        renderFinderError('Search failed', 'Could not connect to the search service. You can still use Ultimate Guitar, Songsterr, or Paste & Clean above.');
    }
}

function renderFinderResults(results, query = '') {
    finderElements.results.innerHTML = '';
    finderElements.empty.classList.add('hidden');

    results.forEach(result => {
        const title = result.title || 'Unknown Title';
        const artist = result.artist || 'Unknown Artist';
        const source = result.source;
        const url = result.url;

        const card = document.createElement('div');
        card.className = 'finder-result-card';
        card.innerHTML = `
            <div class="finder-result-title">${escapeHTML(title)}</div>
            <div class="finder-result-artist">${escapeHTML(artist)}</div>
            <div class="finder-result-meta">${buildMetaBadgesHTML(result)}</div>
            <div class="finder-result-actions">
                <a class="finder-btn finder-btn-primary finder-source-btn" href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">
                    Open Source <i class="fa-solid fa-arrow-up-right-from-square"></i>
                </a>
                <button type="button" class="finder-btn finder-btn-secondary finder-preview-btn">
                    <i class="fa-solid fa-eye"></i> Preview
                </button>
                <button type="button" class="finder-btn finder-btn-secondary finder-use-btn">
                    <i class="fa-solid fa-download"></i> Use This
                </button>
            </div>
            <div class="finder-preview-drawer hidden"></div>
        `;

        const metaEl = card.querySelector('.finder-result-meta');
        const previewBtn = card.querySelector('.finder-preview-btn');
        const useBtn = card.querySelector('.finder-use-btn');
        const drawer = card.querySelector('.finder-preview-drawer');

        previewBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const isOpen = !drawer.classList.contains('hidden');
            if (isOpen && drawer.dataset.loaded === 'true') {
                drawer.classList.add('hidden');
                previewBtn.innerHTML = '<i class="fa-solid fa-eye"></i> Preview';
                return;
            }
            if (isOpen && drawer.dataset.blocked === 'true') {
                drawer.classList.add('hidden');
                previewBtn.innerHTML = '<i class="fa-solid fa-eye"></i> Preview';
                return;
            }

            drawer.classList.remove('hidden');
            previewBtn.innerHTML = '<i class="fa-solid fa-eye-slash"></i> Hide';

            if (drawer.dataset.loaded === 'true') return;

            drawer.innerHTML = '<div class="finder-preview-status"><i class="fa-solid fa-spinner fa-spin"></i> Loading preview...</div>';
            try {
                const chart = await fetchChordChart(source, url);
                if (chart.key && !result.key) result.key = chart.key;
                if (chart.capo != null && result.capo == null) result.capo = chart.capo;
                metaEl.innerHTML = buildMetaBadgesHTML(result);

                drawer.innerHTML = `<pre class="finder-preview-content">${escapeHTML(chart.chords)}</pre>`;
                drawer.dataset.loaded = 'true';
                delete drawer.dataset.blocked;
            } catch (err) {
                console.error('Failed to preview chords:', err);
                if (err.blocked) {
                    drawer.dataset.blocked = 'true';
                    renderBlockedDrawer(drawer, {
                        title,
                        artist,
                        url,
                        message: `${SOURCE_LABELS[source] || source} blocked direct fetching. Open the page and use Paste & Clean.`
                    });
                } else {
                    drawer.innerHTML = `<div class="finder-preview-status">Preview failed: ${escapeHTML(err.message)}</div>`;
                }
            }
        });

        useBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const originalHTML = useBtn.innerHTML;
            const cacheKey = `${source}:${url}`;
            if (!finderChartCache.has(cacheKey)) {
                useBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading...';
                useBtn.disabled = true;
            }

            try {
                const chart = await fetchChordChart(source, url);
                editorElements.id.value = '';
                editorElements.title.value = chart.title || title;
                editorElements.artist.value = chart.artist || artist;
                editorElements.chords.value = chart.chords;
                editorElements.actions.classList.add('hidden');
                navigateTo('editor', null);
            } catch (err) {
                console.error('Failed to fetch chords:', err);
                useBtn.innerHTML = originalHTML;
                useBtn.disabled = false;
                if (err.blocked) {
                    drawer.dataset.blocked = 'true';
                    previewBtn.innerHTML = '<i class="fa-solid fa-eye-slash"></i> Hide';
                    renderBlockedDrawer(drawer, {
                        title,
                        artist,
                        url,
                        message: `${SOURCE_LABELS[source] || source} blocked direct fetching. Open the page and use Paste & Clean.`
                    });
                } else {
                    drawer.classList.remove('hidden');
                    drawer.innerHTML = `<div class="finder-preview-status">Fetch failed: ${escapeHTML(err.message)}</div>`;
                }
            }
        });

        finderElements.results.appendChild(card);
    });

    if (query) {
        const songsterrLink = document.createElement('a');
        songsterrLink.className = 'finder-songsterr-link';
        songsterrLink.href = `https://www.songsterr.com/?pattern=${encodeURIComponent(query)}`;
        songsterrLink.target = '_blank';
        songsterrLink.rel = 'noopener noreferrer';
        songsterrLink.innerHTML = 'Open on Songsterr <i class="fa-solid fa-arrow-up-right-from-square"></i>';
        finderElements.results.appendChild(songsterrLink);
    }
}

function renderFinderError(title, message) {
    finderElements.results.innerHTML = '';
    finderElements.empty.classList.remove('hidden');
    finderElements.emptyTitle.textContent = title;
    finderElements.emptyText.textContent = message;
}

// Boot
init();

