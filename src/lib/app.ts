import {
  BACKDROP_FALLBACK,
  FEED_TITLES,
  GENRE_NAMES,
  POSTER_FALLBACK,
  PROGRESS_ORIGINS,
  SERVERS,
  STILL_FALLBACK,
  TMDB_IMG,
} from './constants';
import {
  buildBackupPayload,
  clearHistoryStorage,
  clearWatchlistStorage,
  getCustomTmdbKey,
  getHistoryEntry,
  importBackupPayload,
  loadHistory,
  loadSettings,
  loadWatchlist,
  removeHistoryEntry,
  resetAllStorage,
  savePreferredServer,
  saveShowRatings,
  saveWatchlist,
  setCustomTmdbKey,
  upsertHistoryEntry,
} from './storage';
import { bindThemeListeners, syncThemeUI, toggleTheme } from './theme';
import {
  fetchBrandCatalog,
  fetchCollectionParts,
  fetchFeedPage,
  fetchHomeExtras,
  fetchPersonCredits,
  fetchTitleDetails,
  fetchTvSeason,
  normalizeItem,
  pickRandomTitle,
  releaseStatus,
  searchTmdb,
  tmdbGet,
} from './tmdb';
import type {
  EpisodeItem,
  HistoryEntry,
  MediaItem,
  SearchFilters,
  SeasonSummary,
  TitleDetailsResponse,
} from './types';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

function itemKey(item: Pick<MediaItem, 'id' | 'mediaType'>): string {
  return `${item.mediaType}:${item.id}`;
}

function posterUrl(path: string, size = 'w342'): string {
  return path ? `${TMDB_IMG}/${size}${path}` : POSTER_FALLBACK;
}

function backdropUrl(path: string): string {
  return path ? `${TMDB_IMG}/w1280${path}` : BACKDROP_FALLBACK;
}

function selectedBackdropUrl(item: MediaItem): string {
  if (item.backdropPath) return `${TMDB_IMG}/w780${item.backdropPath}`;
  if (item.posterPath) return `${TMDB_IMG}/w500${item.posterPath}`;
  return BACKDROP_FALLBACK;
}

function mediaLabel(type: MediaItem['mediaType']): string {
  if (type === 'tv') return 'Series';
  if (type === 'person') return 'Person';
  return 'Movie';
}

function formatGenres(ids: number[]): string {
  if (!ids.length) return '';
  return ids
    .map((id) => GENRE_NAMES[id])
    .filter(Boolean)
    .slice(0, 3)
    .join(', ');
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function attachDialogDismiss(dialog: HTMLDialogElement): void {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const inside =
      rect.top <= event.clientY &&
      event.clientY <= rect.top + rect.height &&
      rect.left <= event.clientX &&
      event.clientX <= rect.left + rect.width;
    if (!inside) dialog.close();
  });
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

const settings = loadSettings();

const state = {
  spotlightItems: [] as MediaItem[],
  spotlightIndex: 0,
  chartType: 'all' as 'all' | 'movie' | 'tv',
  chartItems: [] as MediaItem[],
  feed: 'trending',
  query: '',
  filters: {
    type: 'all',
    genre: '',
    year: '',
    sort: 'relevance',
  } as SearchFilters,
  page: 1,
  totalPages: 1,
  catalogItems: [] as MediaItem[],
  activeBrand: null as { kind: 'network' | 'studio'; id: number; name: string } | null,
  activeCollection: null as { id: number; name: string } | null,
  activePerson: null as { id: number; name: string } | null,
  watchlist: loadWatchlist(),
  history: loadHistory(),
  preferredServer: settings.preferredServer,
  showRatings: settings.showRatings,
  selectedItem: null as MediaItem | null,
  selectedTrailerKey: null as string | null,
  watchItem: null as MediaItem | null,
  watchSeason: 1,
  watchEpisode: 1,
  watchServer: settings.preferredServer,
  watchSeasons: [] as SeasonSummary[],
  watchEpisodes: [] as EpisodeItem[],
  lastProgressSave: 0,
  chartReqId: 0,
  catalogReqId: 0,
  detailReqId: 0,
  episodeReqId: 0,
  surprisePick: null as MediaItem | null,
  mobilePane: 'catalog' as 'browse' | 'catalog' | 'details',
  tabletSide: 'browse' as 'browse' | 'details',
};

const els = {
  brandHomeBtn: byId<HTMLButtonElement>('brand-home-btn'),
  surpriseOpenBtn: byId<HTMLButtonElement>('surprise-open-btn'),
  shortcutsOpenBtn: byId<HTMLButtonElement>('shortcuts-open-btn'),
  themeToggle: byId<HTMLButtonElement>('theme-toggle'),
  settingsOpenBtn: byId<HTMLButtonElement>('settings-open-btn'),
  workspace: byId<HTMLElement>('main-content'),

  leftContinueCount: byId<HTMLElement>('left-continue-count'),
  leftWatchlistCount: byId<HTMLElement>('left-watchlist-count'),
  leftClearWatchlistBtn: byId<HTMLButtonElement>('left-clear-watchlist-btn'),
  chartsState: byId<HTMLElement>('charts-state'),
  chartsList: byId<HTMLOListElement>('charts-list'),

  browseView: byId<HTMLElement>('browse-view'),
  centerHeading: byId<HTMLHeadingElement>('center-heading'),
  catalogCount: byId<HTMLElement>('catalog-count'),
  catalogSearchForm: byId<HTMLFormElement>('catalog-search-form'),
  catalogSearchInput: byId<HTMLInputElement>('catalog-search'),
  searchClearBtn: byId<HTMLButtonElement>('search-clear-btn'),
  genreControl: byId<HTMLElement>('genre-control'),
  genreSelect: byId<HTMLSelectElement>('genre-select'),
  filtersToggleBtn: byId<HTMLButtonElement>('filters-toggle-btn'),
  watchlistClearBtn: byId<HTMLButtonElement>('watchlist-clear-btn'),
  filterStrip: byId<HTMLElement>('filter-strip'),
  filterType: byId<HTMLSelectElement>('filter-type'),
  filterYear: byId<HTMLSelectElement>('filter-year'),
  filterSort: byId<HTMLSelectElement>('filter-sort'),
  filterResetBtn: byId<HTMLButtonElement>('filter-reset-btn'),

  continueSection: byId<HTMLElement>('continue-section'),
  continueClearBtn: byId<HTMLButtonElement>('continue-clear-btn'),
  continueStrip: byId<HTMLElement>('continue-strip'),

  featuredStrip: byId<HTMLElement>('featured-strip'),
  heroImg: byId<HTMLImageElement>('hero-img'),
  heroCounter: byId<HTMLElement>('hero-counter'),
  heroPrevBtn: byId<HTMLButtonElement>('hero-prev-btn'),
  heroNextBtn: byId<HTMLButtonElement>('hero-next-btn'),
  heroAlert: byId<HTMLElement>('hero-alert'),
  heroAlertText: byId<HTMLElement>('hero-alert-text'),
  heroRetryBtn: byId<HTMLButtonElement>('hero-retry-btn'),
  heroTitle: byId<HTMLHeadingElement>('hero-title'),
  heroMeta: byId<HTMLElement>('hero-meta'),
  heroOverview: byId<HTMLElement>('hero-overview'),
  heroWatchBtn: byId<HTMLButtonElement>('hero-watch-btn'),
  heroSaveBtn: byId<HTMLButtonElement>('hero-save-btn'),

  catalogState: byId<HTMLElement>('catalog-state'),
  catalogGrid: byId<HTMLElement>('catalog-grid'),
  catalogFooter: byId<HTMLElement>('catalog-footer'),
  loadMoreBtn: byId<HTMLButtonElement>('load-more-btn'),

  watchView: byId<HTMLElement>('watch-view'),
  watchBackBtn: byId<HTMLButtonElement>('watch-back-btn'),
  watchHeading: byId<HTMLHeadingElement>('watch-heading'),
  watchEpisodePill: byId<HTMLElement>('watch-episode-pill'),
  watchShareBtn: byId<HTMLButtonElement>('watch-share-btn'),
  watchExternalLink: byId<HTMLAnchorElement>('watch-external-link'),
  watchSaveBtn: byId<HTMLButtonElement>('watch-save-btn'),
  watchServerButtons: byId<HTMLElement>('watch-server-buttons'),
  watchNextServerBtn: byId<HTMLButtonElement>('watch-next-server-btn'),
  watchStage: byId<HTMLElement>('watch-stage'),
  episodeSection: byId<HTMLElement>('episode-section'),
  seasonSelect: byId<HTMLSelectElement>('season-select'),
  prevEpBtn: byId<HTMLButtonElement>('prev-ep-btn'),
  nextEpBtn: byId<HTMLButtonElement>('next-ep-btn'),
  episodeState: byId<HTMLElement>('episode-state'),
  episodeGrid: byId<HTMLElement>('episode-grid'),
  watchRecsSection: byId<HTMLElement>('watch-recs-section'),
  watchRecsGrid: byId<HTMLElement>('watch-recs-grid'),

  selectedWatchBtn: byId<HTMLButtonElement>('selected-watch-btn'),
  selectedImg: byId<HTMLImageElement>('selected-img'),
  selectedTitle: byId<HTMLHeadingElement>('selected-title'),
  selectedMeta: byId<HTMLElement>('selected-meta'),
  selectedPlayBtn: byId<HTMLButtonElement>('selected-play-btn'),
  selectedSaveBtn: byId<HTMLButtonElement>('selected-save-btn'),
  selectedTrailerBtn: byId<HTMLButtonElement>('selected-trailer-btn'),
  detailsBody: byId<HTMLElement>('details-body'),

  trailerDialog: byId<HTMLDialogElement>('trailer-dialog'),
  trailerTitle: byId<HTMLHeadingElement>('trailer-title'),
  trailerCloseBtn: byId<HTMLButtonElement>('trailer-close-btn'),
  trailerStage: byId<HTMLElement>('trailer-stage'),

  settingsDialog: byId<HTMLDialogElement>('settings-dialog'),
  settingsCloseBtn: byId<HTMLButtonElement>('settings-close-btn'),
  settingsServerSelect: byId<HTMLSelectElement>('settings-server-select'),
  settingsRatingsSwitch: byId<HTMLButtonElement>('settings-ratings-switch'),
  apikeyForm: byId<HTMLFormElement>('apikey-form'),
  apikeyInput: byId<HTMLInputElement>('apikey-input'),
  apikeyResetBtn: byId<HTMLButtonElement>('apikey-reset-btn'),
  backupExportBtn: byId<HTMLButtonElement>('backup-export-btn'),
  backupImportBtn: byId<HTMLButtonElement>('backup-import-btn'),
  backupImportInput: byId<HTMLInputElement>('backup-import-input'),
  settingsClearHistoryBtn: byId<HTMLButtonElement>('settings-clear-history-btn'),
  settingsClearWatchlistBtn: byId<HTMLButtonElement>('settings-clear-watchlist-btn'),
  settingsResetBtn: byId<HTMLButtonElement>('settings-reset-btn'),
  settingsFeedback: byId<HTMLElement>('settings-feedback'),

  surpriseDialog: byId<HTMLDialogElement>('surprise-dialog'),
  surpriseCloseBtn: byId<HTMLButtonElement>('surprise-close-btn'),
  surpriseType: byId<HTMLSelectElement>('surprise-type'),
  surpriseGenre: byId<HTMLSelectElement>('surprise-genre'),
  surpriseRollBtn: byId<HTMLButtonElement>('surprise-roll-btn'),
  surpriseState: byId<HTMLElement>('surprise-state'),
  surpriseResult: byId<HTMLElement>('surprise-result'),
  surpriseImg: byId<HTMLImageElement>('surprise-img'),
  surpriseResultTitle: byId<HTMLHeadingElement>('surprise-result-title'),
  surpriseResultMeta: byId<HTMLElement>('surprise-result-meta'),
  surpriseResultOverview: byId<HTMLElement>('surprise-result-overview'),
  surpriseWatchBtn: byId<HTMLButtonElement>('surprise-watch-btn'),
  surpriseInspectBtn: byId<HTMLButtonElement>('surprise-inspect-btn'),

  shortcutsDialog: byId<HTMLDialogElement>('shortcuts-dialog'),
  shortcutsCloseBtn: byId<HTMLButtonElement>('shortcuts-close-btn'),
};

/* --- Ratings & Settings Sync --- */
function applyShowRatings(): void {
  document.body.dataset.hideRatings = state.showRatings ? 'false' : 'true';
  els.settingsRatingsSwitch.setAttribute('aria-checked', String(state.showRatings));
}

function showSettingsFeedback(message: string, isError = false): void {
  els.settingsFeedback.textContent = message;
  els.settingsFeedback.className = isError ? 'field-feedback is-error' : 'field-feedback';
  els.settingsFeedback.hidden = false;
}

/* --- Responsive Pane Switcher --- */
function syncPaneTabs(): void {
  const isTablet = window.innerWidth >= 640 && window.innerWidth < 1024;
  els.workspace.dataset.mobilePane = state.mobilePane;
  els.workspace.dataset.tabletSide = state.tabletSide;

  document.querySelectorAll<HTMLButtonElement>('[data-pane-tab]').forEach((btn) => {
    const tab = btn.dataset.paneTab || 'catalog';
    const active = isTablet ? tab === state.tabletSide : tab === state.mobilePane;
    btn.setAttribute('aria-pressed', String(active));
  });
}

function showCenterOnSmallScreens(): void {
  if (window.innerWidth < 640) {
    state.mobilePane = 'catalog';
    syncPaneTabs();
  }
}

function revealDetailsOnSmallScreens(): void {
  if (window.innerWidth < 640) {
    state.mobilePane = 'details';
    syncPaneTabs();
  } else if (window.innerWidth < 1024) {
    state.tabletSide = 'details';
    syncPaneTabs();
  }
}

/* --- URL Routing --- */
function setUrlParams(params: Record<string, string | number | undefined>, mode: 'push' | 'replace' = 'replace'): void {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const qs = sp.toString();
  const nextUrl = window.location.pathname + (qs ? `?${qs}` : '');
  const current = window.location.pathname + window.location.search;
  if (nextUrl === current) return;
  if (mode === 'push') window.history.pushState({}, '', nextUrl);
  else window.history.replaceState({}, '', nextUrl);
}

/* --- Watchlist & History Helpers --- */
function isSaved(item: MediaItem | null): boolean {
  if (!item || item.mediaType === 'person') return false;
  const key = itemKey(item);
  return state.watchlist.some((entry) => itemKey(entry) === key);
}

function toggleWatchlist(item: MediaItem | null): void {
  if (!item || item.mediaType === 'person') return;
  const key = itemKey(item);
  const idx = state.watchlist.findIndex((entry) => itemKey(entry) === key);
  if (idx >= 0) {
    state.watchlist.splice(idx, 1);
  } else {
    state.watchlist.unshift({ ...item });
  }
  saveWatchlist(state.watchlist);
  syncWatchlistAndHistoryUI();
}

function syncWatchlistAndHistoryUI(): void {
  const wlCount = state.watchlist.length;
  els.leftWatchlistCount.textContent = String(wlCount);
  els.leftClearWatchlistBtn.hidden = wlCount === 0;
  els.leftContinueCount.textContent = String(state.history.length);

  const inWatchlistView =
    state.feed === 'watchlist' &&
    !state.query &&
    !state.activeBrand &&
    !state.activeCollection &&
    !state.activePerson;
  els.watchlistClearBtn.hidden = !(inWatchlistView && wlCount > 0);

  renderSpotlight();
  syncSelectedSaveBtn();
  syncWatchSaveBtn();
  renderContinueStrip();

  document.querySelectorAll<HTMLButtonElement>('[data-save-key]').forEach((btn) => {
    const key = btn.dataset.saveKey || '';
    const saved = state.watchlist.some((entry) => itemKey(entry) === key);
    const isChart = btn.classList.contains('chart-row-save');
    btn.setAttribute('aria-pressed', String(saved));
    btn.textContent = isChart ? (saved ? '✓' : '+') : saved ? 'Saved' : 'Save';
  });

  if (inWatchlistView) {
    renderCatalogGrid(state.watchlist, true);
  } else if (
    state.feed === 'continue' &&
    !state.query &&
    !state.activeBrand &&
    !state.activeCollection &&
    !state.activePerson
  ) {
    renderHistoryAsCatalog();
  }
}

function syncSelectedSaveBtn(): void {
  const item = state.selectedItem;
  if (!item || item.mediaType === 'person') {
    els.selectedSaveBtn.disabled = true;
    els.selectedSaveBtn.setAttribute('aria-pressed', 'false');
    els.selectedSaveBtn.textContent = 'Save';
    els.selectedSaveBtn.classList.remove('btn-saved');
    return;
  }
  const saved = isSaved(item);
  els.selectedSaveBtn.disabled = false;
  els.selectedSaveBtn.setAttribute('aria-pressed', String(saved));
  els.selectedSaveBtn.textContent = saved ? 'Saved' : 'Save';
  els.selectedSaveBtn.classList.toggle('btn-saved', saved);
}

function syncWatchSaveBtn(): void {
  const item = state.watchItem;
  if (!item) return;
  const saved = isSaved(item);
  els.watchSaveBtn.setAttribute('aria-pressed', String(saved));
  els.watchSaveBtn.textContent = saved ? 'Saved' : 'Save';
  els.watchSaveBtn.classList.toggle('btn-saved', saved);
}

/* --- Continue Watching Strip --- */
function renderContinueStrip(): void {
  const showStrip =
    state.feed === 'trending' &&
    !state.query &&
    !state.activeBrand &&
    !state.activeCollection &&
    !state.activePerson &&
    state.history.length > 0;

  els.continueSection.hidden = !showStrip;
  if (!showStrip) {
    els.continueStrip.textContent = '';
    return;
  }

  els.continueStrip.textContent = '';
  const frag = document.createDocumentFragment();
  state.history.slice(0, 6).forEach((entry) => {
    frag.appendChild(buildContinueCard(entry));
  });
  els.continueStrip.appendChild(frag);
}

function buildContinueCard(entry: HistoryEntry): HTMLElement {
  const card = document.createElement('article');
  card.className = 'continue-card';

  const thumb = document.createElement('div');
  thumb.className = 'continue-thumb';
  const img = document.createElement('img');
  img.src = entry.backdropPath
    ? `${TMDB_IMG}/w300${entry.backdropPath}`
    : posterUrl(entry.posterPath, 'w154');
  img.width = 72;
  img.height = 44;
  img.loading = 'lazy';
  img.alt = '';
  thumb.appendChild(img);

  const mainBtn = document.createElement('button');
  mainBtn.type = 'button';
  mainBtn.className = 'continue-main';
  mainBtn.addEventListener('click', () => {
    enterWatchMode(
      {
        ...entry,
        releaseDate: '',
        voteAverage: Number(entry.rating) || 0,
        popularity: 0,
      },
      entry.season,
      entry.episode,
      entry.server || state.preferredServer,
      true
    );
  });

  const title = document.createElement('span');
  title.className = 'continue-title';
  title.textContent = entry.title;

  const sub = document.createElement('span');
  sub.className = 'continue-sub';
  const epLabel = entry.mediaType === 'tv' ? `S${entry.season} E${entry.episode}` : 'Movie';
  const timeLabel =
    entry.duration > 0 && entry.currentTime > 10
      ? ` | ${formatTime(entry.currentTime)} / ${formatTime(entry.duration)}`
      : '';
  sub.textContent = epLabel + timeLabel;

  mainBtn.appendChild(title);
  mainBtn.appendChild(sub);

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'continue-remove';
  removeBtn.setAttribute('aria-label', `Remove ${entry.title} from Continue Watching`);
  removeBtn.textContent = '×';
  removeBtn.addEventListener('click', () => {
    state.history = removeHistoryEntry(entry.id, entry.mediaType);
    syncWatchlistAndHistoryUI();
  });

  card.appendChild(thumb);
  card.appendChild(mainBtn);
  card.appendChild(removeBtn);

  if (entry.duration > 0 && entry.currentTime > 0) {
    const pct = Math.min(100, Math.round((entry.currentTime / entry.duration) * 100));
    const bar = document.createElement('div');
    bar.className = 'continue-progress';
    const fill = document.createElement('div');
    fill.className = 'continue-progress-fill';
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    card.appendChild(bar);
  }

  return card;
}

/* --- Featured Spotlight --- */
function renderSpotlight(): void {
  const items = state.spotlightItems;
  if (!items.length) {
    els.heroCounter.textContent = '0 / 0';
    els.heroPrevBtn.disabled = true;
    els.heroNextBtn.disabled = true;
    els.heroWatchBtn.disabled = true;
    els.heroSaveBtn.disabled = true;
    return;
  }

  const item = items[state.spotlightIndex];
  const total = items.length;
  els.heroCounter.textContent = `${state.spotlightIndex + 1} / ${total}`;
  els.heroPrevBtn.disabled = total < 2;
  els.heroNextBtn.disabled = total < 2;
  els.heroWatchBtn.disabled = false;
  els.heroSaveBtn.disabled = false;

  els.heroImg.src = backdropUrl(item.backdropPath);
  els.heroImg.alt = `${item.title} still backdrop`;
  els.heroTitle.textContent = item.title;

  const genres = formatGenres(item.genreIds);
  const upcoming = releaseStatus(item);
  const parts = [mediaLabel(item.mediaType), upcoming ? upcoming.short : item.year, `TMDB ${item.rating}`];
  if (genres) parts.push(genres);
  els.heroMeta.textContent = parts.join(' | ');
  els.heroOverview.textContent = item.overview || 'No synopsis available.';
  els.heroWatchBtn.textContent = upcoming ? 'Preview' : 'Watch Now';

  const saved = isSaved(item);
  els.heroSaveBtn.setAttribute('aria-pressed', String(saved));
  els.heroSaveBtn.textContent = saved ? 'Saved in Watchlist' : 'Save to Watchlist';
  els.heroSaveBtn.classList.toggle('btn-saved', saved);
}

async function loadSpotlight(): Promise<void> {
  els.heroAlert.hidden = true;
  try {
    const data = await tmdbGet<{ results?: Array<Record<string, unknown>> }>('/trending/all/week', {
      page: 1,
    });
    const candidates = (data.results || [])
      .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
      .map((r) => normalizeItem(r))
      .filter((item) => Boolean(item.backdropPath));

    const released = candidates.filter((item) => !releaseStatus(item));
    const upcoming = candidates.filter((item) => Boolean(releaseStatus(item)));
    const list = [...released, ...upcoming].slice(0, 5);

    if (!list.length) throw new Error('No featured titles returned.');
    state.spotlightItems = list;
    state.spotlightIndex = 0;
    renderSpotlight();
    if (!state.selectedItem) {
      selectItem(list[0], false);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Request failed';
    els.heroAlertText.textContent = `Could not load featured title (${msg}).`;
    els.heroAlert.hidden = false;
    els.heroTitle.textContent = 'Featured feed unavailable';
    els.heroMeta.textContent = 'Check network connection or TMDB API key.';
    els.heroOverview.textContent = 'Use Retry above or set a custom TMDB API key in Settings.';
  }
}

/* --- Top 10 Chart --- */
function renderChartState(message: string, isError: boolean): void {
  els.chartsList.hidden = true;
  els.chartsState.hidden = false;
  els.chartsState.className = isError ? 'state-box is-error' : 'state-box';
  els.chartsState.textContent = '';

  const p = document.createElement('p');
  p.textContent = message;
  els.chartsState.appendChild(p);

  if (isError) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-sm';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => loadTopChart(state.chartType));
    els.chartsState.appendChild(retry);
  }
}

function syncActiveHighlights(): void {
  const activeKey = state.selectedItem ? itemKey(state.selectedItem) : '';
  els.chartsList.querySelectorAll<HTMLElement>('.chart-row').forEach((row) => {
    row.classList.toggle('is-active', row.dataset.key === activeKey);
  });
  els.catalogGrid.querySelectorAll<HTMLElement>('.poster-card').forEach((card) => {
    card.classList.toggle('is-selected', card.dataset.key === activeKey);
  });
}

function renderTopChart(): void {
  els.chartsList.textContent = '';
  if (!state.chartItems.length) {
    renderChartState('No Top 10 titles found.', false);
    return;
  }

  els.chartsState.hidden = true;
  els.chartsList.hidden = false;

  state.chartItems.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'chart-row';
    li.dataset.key = itemKey(item);

    const rank = document.createElement('span');
    rank.className = 'chart-rank';
    rank.textContent = String(idx + 1).padStart(2, '0');

    const thumb = document.createElement('div');
    thumb.className = 'chart-thumb';
    const img = document.createElement('img');
    img.src = posterUrl(item.posterPath, 'w154');
    img.width = 34;
    img.height = 50;
    img.loading = 'lazy';
    img.alt = '';
    thumb.appendChild(img);

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'chart-row-main';
    mainBtn.addEventListener('click', () => selectItem(item, true));

    const titleSpan = document.createElement('span');
    titleSpan.className = 'chart-row-title';
    titleSpan.textContent = item.title;

    const subSpan = document.createElement('span');
    subSpan.className = 'chart-row-sub';
    subSpan.textContent = `${mediaLabel(item.mediaType)} | ${item.year} | ${item.rating}`;

    mainBtn.appendChild(titleSpan);
    mainBtn.appendChild(subSpan);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn chart-row-save';
    saveBtn.dataset.saveKey = itemKey(item);
    const saved = isSaved(item);
    saveBtn.setAttribute('aria-pressed', String(saved));
    saveBtn.textContent = saved ? '✓' : '+';
    saveBtn.setAttribute('aria-label', `${saved ? 'Remove' : 'Add'} ${item.title} watchlist`);
    saveBtn.addEventListener('click', () => toggleWatchlist(item));

    li.appendChild(rank);
    li.appendChild(thumb);
    li.appendChild(mainBtn);
    li.appendChild(saveBtn);
    els.chartsList.appendChild(li);
  });

  syncActiveHighlights();
}

async function loadTopChart(chartType: 'all' | 'movie' | 'tv'): Promise<void> {
  state.chartType = chartType;
  document.querySelectorAll<HTMLButtonElement>('[data-chart-type]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.chartType === chartType));
  });

  const reqId = ++state.chartReqId;
  const label = chartType === 'all' ? 'trending' : chartType === 'tv' ? 'series' : 'movies';
  renderChartState(`Loading Top 10 ${label}...`, false);

  try {
    const data = await tmdbGet<{ results?: Array<Record<string, unknown>> }>(
      `/trending/${chartType}/week`,
      { page: 1 }
    );
    if (reqId !== state.chartReqId) return;
    const fallback = chartType === 'all' ? null : chartType;
    state.chartItems = (data.results || [])
      .filter((r) => r.media_type !== 'person')
      .slice(0, 10)
      .map((r) => normalizeItem(r, fallback));
    renderTopChart();
  } catch (err) {
    if (reqId !== state.chartReqId) return;
    const msg = err instanceof Error ? err.message : 'Request failed';
    renderChartState(`Could not load Top 10 (${msg}).`, true);
  }
}

/* --- Center Browse / Grid --- */
function updateBrowseNavUI(): void {
  const inRootFeed =
    !state.query && !state.activeBrand && !state.activeCollection && !state.activePerson;

  document.querySelectorAll<HTMLElement>('[data-feed-row]').forEach((row) => {
    const active = inRootFeed && row.dataset.feedRow === state.feed;
    row.classList.toggle('is-selected', active);
    const btn = row.querySelector('button');
    if (btn) {
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }
  });

  const isLocalList =
    inRootFeed &&
    (state.feed === 'watchlist' ||
      state.feed === 'continue' ||
      state.feed === 'networks' ||
      state.feed === 'collections');

  els.featuredStrip.hidden =
    !inRootFeed || state.feed !== 'trending' || Boolean(state.filters.genre || state.filters.year || state.filters.type !== 'all');
  els.genreControl.hidden = isLocalList;
  els.watchlistClearBtn.hidden = !(inRootFeed && state.feed === 'watchlist' && state.watchlist.length > 0);
  els.leftClearWatchlistBtn.hidden = state.watchlist.length === 0;

  if (state.activePerson) {
    els.centerHeading.textContent = `${state.activePerson.name} Credits`;
  } else if (state.activeBrand) {
    els.centerHeading.textContent = state.activeBrand.name;
  } else if (state.activeCollection) {
    els.centerHeading.textContent = state.activeCollection.name;
  } else if (state.query) {
    els.centerHeading.textContent = `Search: "${state.query}"`;
  } else {
    els.centerHeading.textContent = FEED_TITLES[state.feed] || 'Catalog';
  }

  renderContinueStrip();
}

function renderCatalogState(message: string, mode: 'loading' | 'error' | 'empty' | 'local-empty'): void {
  els.catalogGrid.hidden = true;
  els.catalogFooter.hidden = true;
  els.catalogState.hidden = false;
  els.catalogState.className = mode === 'error' ? 'state-box is-error' : 'state-box';
  els.catalogState.textContent = '';

  const p = document.createElement('p');
  p.textContent = message;
  els.catalogState.appendChild(p);

  if (mode === 'error') {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => loadCatalog(1, false));
    els.catalogState.appendChild(retry);
  } else if (mode === 'empty') {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'btn';
    reset.textContent = 'Reset filters';
    reset.addEventListener('click', resetCatalogFilters);
    els.catalogState.appendChild(reset);
  }
}

function buildPosterCard(item: MediaItem, inWatchlistMode: boolean): HTMLElement {
  const card = document.createElement('article');
  card.className = 'poster-card';
  card.dataset.key = itemKey(item);

  const mediaBtn = document.createElement('button');
  mediaBtn.type = 'button';
  mediaBtn.className = 'poster-media-btn';
  mediaBtn.setAttribute(
    'aria-label',
    item.mediaType === 'person' ? `View credits for ${item.title}` : `Select ${item.title}`
  );
  mediaBtn.addEventListener('click', () => {
    if (item.mediaType === 'person') {
      openPersonCredits(item.id, item.title);
    } else {
      selectItem(item, true);
    }
  });

  const img = document.createElement('img');
  img.src = posterUrl(item.posterPath, 'w342');
  img.width = 342;
  img.height = 513;
  img.loading = 'lazy';
  img.alt = `${item.title} ${item.mediaType === 'person' ? 'photo' : 'poster'}`;
  mediaBtn.appendChild(img);

  const body = document.createElement('div');
  body.className = 'poster-card-body';

  const titleBtn = document.createElement('button');
  titleBtn.type = 'button';
  titleBtn.className = 'poster-title-btn';
  titleBtn.textContent = item.title;
  titleBtn.addEventListener('click', () => {
    if (item.mediaType === 'person') {
      openPersonCredits(item.id, item.title);
    } else {
      selectItem(item, true);
    }
  });

  const metaRow = document.createElement('div');
  metaRow.className = 'poster-meta-row';

  const info = document.createElement('span');
  if (item.mediaType === 'person') {
    info.textContent = item.department || 'Filmography';
  } else {
    info.innerHTML = `${item.year} <span class="rating-badge">| ${item.rating}</span>`;
  }

  const upcoming = item.mediaType !== 'person' ? releaseStatus(item) : null;
  const tag = document.createElement('span');
  tag.className = upcoming ? 'type-tag is-upcoming' : 'type-tag';
  tag.textContent = upcoming ? upcoming.short : mediaLabel(item.mediaType);

  metaRow.appendChild(info);
  metaRow.appendChild(tag);

  const actions = document.createElement('div');
  actions.className = 'poster-card-actions';

  if (item.mediaType === 'person') {
    const creditsBtn = document.createElement('button');
    creditsBtn.type = 'button';
    creditsBtn.className = 'btn btn-accent';
    creditsBtn.textContent = 'Credits';
    creditsBtn.addEventListener('click', () => openPersonCredits(item.id, item.title));
    actions.appendChild(creditsBtn);
  } else {
    const watchBtn = document.createElement('button');
    watchBtn.type = 'button';
    watchBtn.className = 'btn btn-accent';
    watchBtn.textContent = upcoming ? 'Preview' : 'Watch';
    watchBtn.addEventListener('click', () => {
      selectItem(item, false);
      enterWatchMode(item, 1, 1, state.preferredServer, true);
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn';
    if (inWatchlistMode) {
      saveBtn.textContent = 'Remove';
      saveBtn.setAttribute('aria-label', `Remove ${item.title} from watchlist`);
    } else {
      saveBtn.dataset.saveKey = itemKey(item);
      const saved = isSaved(item);
      saveBtn.setAttribute('aria-pressed', String(saved));
      saveBtn.textContent = saved ? 'Saved' : 'Save';
    }
    saveBtn.addEventListener('click', () => toggleWatchlist(item));

    actions.appendChild(watchBtn);
    actions.appendChild(saveBtn);
  }

  body.appendChild(titleBtn);
  body.appendChild(metaRow);
  body.appendChild(actions);

  card.appendChild(mediaBtn);
  card.appendChild(body);
  return card;
}

function renderCatalogGrid(items: MediaItem[], inWatchlistMode: boolean): void {
  els.catalogGrid.className = 'poster-grid';
  els.catalogGrid.textContent = '';

  if (!items.length) {
    els.catalogCount.textContent = '0';
    if (inWatchlistMode) {
      renderCatalogState(
        'Your watchlist is empty. Select Save on any film or series to keep it here.',
        'local-empty'
      );
    } else {
      renderCatalogState('No matching titles found. Try another search term or filter.', 'empty');
    }
    return;
  }

  els.catalogState.hidden = true;
  els.catalogGrid.hidden = false;

  const frag = document.createDocumentFragment();
  items.forEach((item) => {
    frag.appendChild(buildPosterCard(item, inWatchlistMode));
  });
  els.catalogGrid.appendChild(frag);

  els.catalogCount.textContent = String(items.length);
  const hideLoadMore =
    inWatchlistMode ||
    Boolean(state.activeCollection) ||
    Boolean(state.activePerson) ||
    state.page >= state.totalPages;
  els.catalogFooter.hidden = hideLoadMore;
  els.loadMoreBtn.disabled = false;
  els.loadMoreBtn.textContent = 'Load more titles';
  syncActiveHighlights();
}

function renderHistoryAsCatalog(): void {
  updateBrowseNavUI();
  els.catalogGrid.className = 'poster-grid';
  els.catalogGrid.textContent = '';

  if (!state.history.length) {
    els.catalogCount.textContent = '0';
    renderCatalogState(
      'No watch history yet. Play any movie or episode to resume it from here.',
      'local-empty'
    );
    return;
  }

  const items: MediaItem[] = state.history.map((h) => ({
    ...h,
    releaseDate: '',
    voteAverage: Number(h.rating) || 0,
    popularity: 0,
  }));
  els.catalogState.hidden = true;
  els.catalogGrid.hidden = false;
  els.catalogFooter.hidden = true;

  const frag = document.createDocumentFragment();
  items.forEach((item, idx) => {
    const entry = state.history[idx];
    const card = buildPosterCard(item, false);
    const watchBtn = card.querySelector<HTMLButtonElement>('.btn-accent');
    if (watchBtn) {
      watchBtn.textContent = entry.mediaType === 'tv' ? `Resume S${entry.season}E${entry.episode}` : 'Resume';
      watchBtn.replaceWith(watchBtn.cloneNode(true));
      const freshWatchBtn = card.querySelector<HTMLButtonElement>('.btn-accent');
      freshWatchBtn?.addEventListener('click', () => {
        selectItem(item, false);
        enterWatchMode(item, entry.season, entry.episode, entry.server || state.preferredServer, true);
      });
    }
    frag.appendChild(card);
  });
  els.catalogGrid.appendChild(frag);
  els.catalogCount.textContent = String(items.length);
  syncActiveHighlights();
}

async function renderNetworksAndStudios(): Promise<void> {
  const reqId = ++state.catalogReqId;
  els.catalogCount.textContent = '...';
  renderCatalogState('Loading streaming networks and studios from TMDB...', 'loading');

  try {
    const data = await fetchHomeExtras();
    if (reqId !== state.catalogReqId) return;

    els.catalogState.hidden = true;
    els.catalogGrid.hidden = false;
    els.catalogFooter.hidden = true;
    els.catalogGrid.className = 'extras-stack';
    els.catalogGrid.textContent = '';

    const buildGroup = (title: string, items: typeof data.networks) => {
      const wrap = document.createElement('div');
      wrap.className = 'catalog-section';
      const h = document.createElement('h2');
      h.className = 'section-subhead-title';
      h.textContent = title;
      const grid = document.createElement('div');
      grid.className = 'brand-grid';

      items.forEach((brand) => {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'brand-tile';
        tile.addEventListener('click', () => {
          state.activeBrand = { kind: brand.kind, id: brand.id, name: brand.name };
          state.activeCollection = null;
          state.activePerson = null;
          loadCatalog(1, false);
        });

        const logoBox = document.createElement('div');
        logoBox.className = 'brand-logo-wrap';
        const img = document.createElement('img');
        img.src = `${TMDB_IMG}/w300${brand.logo}`;
        img.loading = 'lazy';
        img.alt = '';
        logoBox.appendChild(img);

        const label = document.createElement('span');
        label.textContent = brand.name;

        tile.appendChild(logoBox);
        tile.appendChild(label);
        grid.appendChild(tile);
      });

      wrap.appendChild(h);
      wrap.appendChild(grid);
      return wrap;
    };

    els.catalogGrid.appendChild(buildGroup('Streaming Services', data.networks));
    els.catalogGrid.appendChild(buildGroup('Studios', data.studios));
    els.catalogCount.textContent = String(data.networks.length + data.studios.length);
  } catch (err) {
    if (reqId !== state.catalogReqId) return;
    const msg = err instanceof Error ? err.message : 'Request failed';
    renderCatalogState(`Could not load networks and studios (${msg}).`, 'error');
  }
}

async function renderCollectionsCatalog(): Promise<void> {
  const reqId = ++state.catalogReqId;
  els.catalogCount.textContent = '...';
  renderCatalogState('Loading film collections from TMDB...', 'loading');

  try {
    const data = await fetchHomeExtras();
    if (reqId !== state.catalogReqId) return;

    els.catalogState.hidden = true;
    els.catalogGrid.hidden = false;
    els.catalogFooter.hidden = true;
    els.catalogGrid.className = 'collection-grid';
    els.catalogGrid.textContent = '';

    data.collections.forEach((col) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'collection-card';
      btn.addEventListener('click', () => {
        state.activeCollection = { id: col.id, name: col.name };
        state.activeBrand = null;
        state.activePerson = null;
        loadCatalog(1, false);
      });

      const thumb = document.createElement('div');
      thumb.className = 'collection-thumb';
      const img = document.createElement('img');
      img.src = `${TMDB_IMG}/w780${col.backdrop}`;
      img.loading = 'lazy';
      img.alt = `${col.name} backdrop`;
      thumb.appendChild(img);

      const info = document.createElement('div');
      info.className = 'collection-info';
      const name = document.createElement('span');
      name.className = 'collection-name';
      name.textContent = col.name;
      const pill = document.createElement('span');
      pill.className = 'count-pill';
      pill.textContent = `${col.count} films`;

      info.appendChild(name);
      info.appendChild(pill);
      btn.appendChild(thumb);
      btn.appendChild(info);
      els.catalogGrid.appendChild(btn);
    });

    els.catalogCount.textContent = String(data.collections.length);
  } catch (err) {
    if (reqId !== state.catalogReqId) return;
    const msg = err instanceof Error ? err.message : 'Request failed';
    renderCatalogState(`Could not load collections (${msg}).`, 'error');
  }
}

async function openPersonCredits(personId: number, personName: string): Promise<void> {
  leaveWatchMode(false);
  state.activePerson = { id: personId, name: personName };
  state.activeBrand = null;
  state.activeCollection = null;
  state.query = '';
  showCenterOnSmallScreens();
  loadCatalog(1, false);
}

async function loadCatalog(page: number, append: boolean): Promise<void> {
  updateBrowseNavUI();

  const inRootFeed =
    !state.query && !state.activeBrand && !state.activeCollection && !state.activePerson;

  if (inRootFeed) {
    if (state.feed === 'watchlist') {
      renderCatalogGrid(state.watchlist, true);
      return;
    }
    if (state.feed === 'continue') {
      renderHistoryAsCatalog();
      return;
    }
    if (state.feed === 'networks') {
      await renderNetworksAndStudios();
      return;
    }
    if (state.feed === 'collections') {
      await renderCollectionsCatalog();
      return;
    }
  }

  const reqId = ++state.catalogReqId;
  if (append) {
    els.loadMoreBtn.disabled = true;
    els.loadMoreBtn.textContent = 'Loading more...';
  } else {
    els.catalogCount.textContent = '...';
    renderCatalogState(
      state.query ? `Searching TMDB for "${state.query}"...` : 'Loading titles from TMDB...',
      'loading'
    );
  }

  try {
    let result: { items: MediaItem[]; page: number; totalPages: number };

    if (state.activePerson) {
      const person = await fetchPersonCredits(state.activePerson.id);
      if (reqId !== state.catalogReqId) return;
      result = { items: person.credits, page: 1, totalPages: 1 };
    } else if (state.activeCollection) {
      const col = await fetchCollectionParts(state.activeCollection.id);
      if (reqId !== state.catalogReqId) return;
      result = { items: col.parts, page: 1, totalPages: 1 };
    } else if (state.activeBrand) {
      result = await fetchBrandCatalog(state.activeBrand.kind, state.activeBrand.id, page);
    } else if (state.query) {
      result = await searchTmdb(state.query, page, state.filters);
    } else {
      result = await fetchFeedPage(state.feed, page, state.filters);
    }

    if (reqId !== state.catalogReqId) return;
    state.page = result.page;
    state.totalPages = result.totalPages;
    state.catalogItems = append ? state.catalogItems.concat(result.items) : result.items;
    renderCatalogGrid(state.catalogItems, false);
  } catch (err) {
    if (reqId !== state.catalogReqId) return;
    if (append) {
      els.loadMoreBtn.disabled = false;
      els.loadMoreBtn.textContent = 'Retry loading more';
    } else {
      const msg = err instanceof Error ? err.message : 'Request failed';
      els.catalogCount.textContent = 'Err';
      renderCatalogState(`Could not load catalog (${msg}).`, 'error');
    }
  }
}

function resetCatalogFilters(): void {
  state.query = '';
  state.activeBrand = null;
  state.activeCollection = null;
  state.activePerson = null;
  state.feed = 'trending';
  state.filters = { type: 'all', genre: '', year: '', sort: 'relevance' };
  els.catalogSearchInput.value = '';
  els.searchClearBtn.hidden = true;
  els.genreSelect.value = '';
  els.filterType.value = 'all';
  els.filterYear.value = '';
  els.filterSort.value = 'relevance';
  loadCatalog(1, false);
}

/* --- Right Pane: Selected & Details / Cast --- */
async function selectItem(item: MediaItem, switchPane: boolean): Promise<void> {
  if (item.mediaType === 'person') {
    openPersonCredits(item.id, item.title);
    return;
  }

  state.selectedItem = item;
  state.selectedTrailerKey = null;

  els.selectedImg.src = selectedBackdropUrl(item);
  els.selectedImg.alt = `${item.title} backdrop`;
  els.selectedTitle.textContent = item.title;
  const upcoming = releaseStatus(item);
  els.selectedMeta.textContent = `${mediaLabel(item.mediaType)} | ${upcoming ? upcoming.long : item.year} | TMDB ${item.rating}`;

  els.selectedWatchBtn.disabled = false;
  els.selectedPlayBtn.disabled = false;
  els.selectedWatchBtn.textContent = upcoming ? 'Preview' : 'Watch';
  els.selectedPlayBtn.textContent = upcoming ? 'Preview' : 'Watch Now';
  els.selectedTrailerBtn.disabled = true;
  syncSelectedSaveBtn();
  syncActiveHighlights();

  if (switchPane) revealDetailsOnSmallScreens();

  const reqId = ++state.detailReqId;
  els.detailsBody.textContent = '';
  const loading = document.createElement('div');
  loading.className = 'state-box';
  const lp = document.createElement('p');
  lp.textContent = 'Loading synopsis, cast, and trailer from TMDB...';
  loading.appendChild(lp);
  els.detailsBody.appendChild(loading);

  try {
    const data = await fetchTitleDetails(item.id, item.mediaType);
    if (reqId !== state.detailReqId) return;
    renderRightDetails(item, data);
  } catch (err) {
    if (reqId !== state.detailReqId) return;
    const msg = err instanceof Error ? err.message : 'Request failed';
    els.detailsBody.textContent = '';
    const errBox = document.createElement('div');
    errBox.className = 'state-box is-error';
    const mp = document.createElement('p');
    mp.textContent = `Could not load details (${msg}).`;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-sm';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => selectItem(item, false));
    errBox.appendChild(mp);
    errBox.appendChild(retry);
    els.detailsBody.appendChild(errBox);
  }
}

function renderRightDetails(baseItem: MediaItem, fullData: TitleDetailsResponse): void {
  const item = normalizeItem(fullData as unknown as Record<string, unknown>, baseItem.mediaType);
  state.selectedItem = item;

  const runtimeText = fullData.runtime
    ? `${fullData.runtime} min`
    : fullData.number_of_seasons
    ? `${fullData.number_of_seasons} seasons`
    : '';
  const genresText = Array.isArray(fullData.genres)
    ? fullData.genres
        .map((g) => g.name)
        .slice(0, 3)
        .join(', ')
    : '';
  const metaParts = [mediaLabel(item.mediaType), item.year, `TMDB ${item.rating}`];
  if (runtimeText) metaParts.push(runtimeText);
  if (genresText) metaParts.push(genresText);
  els.selectedMeta.textContent = metaParts.join(' | ');

  const videos = fullData.videos?.results || [];
  const trailer =
    videos.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ||
    videos.find((v) => v.site === 'YouTube');
  state.selectedTrailerKey = trailer ? trailer.key : null;
  els.selectedTrailerBtn.disabled = !state.selectedTrailerKey;

  els.detailsBody.textContent = '';

  const overview = document.createElement('p');
  overview.className = 'details-overview';
  overview.textContent = item.overview || 'No synopsis available from TMDB.';
  els.detailsBody.appendChild(overview);

  const castBlock = document.createElement('div');
  const castLabel = document.createElement('p');
  castLabel.className = 'details-label';
  castLabel.textContent = 'Cast (click for filmography)';
  castBlock.appendChild(castLabel);

  const cast = (fullData.credits?.cast || []).slice(0, 8);
  if (cast.length) {
    const chips = document.createElement('div');
    chips.className = 'cast-chips';
    cast.forEach((person) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cast-chip-btn';
      btn.textContent = person.name;
      btn.title = person.character ? `As ${person.character}` : person.name;
      btn.addEventListener('click', () => openPersonCredits(person.id, person.name));
      chips.appendChild(btn);
    });
    castBlock.appendChild(chips);
  } else {
    const none = document.createElement('p');
    none.className = 'details-overview';
    none.textContent = 'Cast information unavailable.';
    castBlock.appendChild(none);
  }
  els.detailsBody.appendChild(castBlock);

  const serversBlock = document.createElement('div');
  const serversLabel = document.createElement('p');
  serversLabel.className = 'details-label';
  serversLabel.textContent = 'Launch Stream Server';
  const serversRow = document.createElement('div');
  serversRow.className = 'details-servers';

  SERVERS.forEach((srv) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm';
    btn.textContent = srv.label;
    btn.addEventListener('click', () => enterWatchMode(item, 1, 1, srv.key, true));
    serversRow.appendChild(btn);
  });

  serversBlock.appendChild(serversLabel);
  serversBlock.appendChild(serversRow);
  els.detailsBody.appendChild(serversBlock);
}

/* --- Watch Mode (6 Servers, TV Episodes, Progress Resume, Share URL) --- */
function getEmbedUrlForWatch(): string {
  const item = state.watchItem;
  if (!item || item.mediaType === 'person') return '';
  const srv = SERVERS.find((s) => s.key === state.watchServer) || SERVERS[0];
  let url =
    item.mediaType === 'tv'
      ? srv.tv(item.id, state.watchSeason, state.watchEpisode)
      : srv.movie(item.id);

  if (srv.startAt && !srv.resumesItself) {
    const entry = getHistoryEntry(item.id, item.mediaType);
    if (
      entry &&
      entry.currentTime > 10 &&
      (item.mediaType === 'movie' ||
        (entry.season === state.watchSeason && entry.episode === state.watchEpisode))
    ) {
      url = srv.startAt(url, entry.currentTime);
    }
  }
  return url;
}

function renderWatchIframe(): void {
  const item = state.watchItem;
  if (!item) return;
  const url = getEmbedUrlForWatch();
  els.watchExternalLink.href = url;
  els.watchStage.textContent = '';

  const frame = document.createElement('iframe');
  frame.src = url;
  frame.title = `${item.title} stream`;
  frame.allowFullscreen = true;
  frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
  frame.referrerPolicy = 'origin';
  els.watchStage.appendChild(frame);

  els.watchServerButtons.querySelectorAll<HTMLButtonElement>('[data-server-key]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.serverKey === state.watchServer));
  });
}

function renderUpcomingStage(item: MediaItem, upcomingLong: string, trailerKey: string | null): void {
  const url = getEmbedUrlForWatch();
  els.watchExternalLink.href = url;
  els.watchStage.textContent = '';

  const box = document.createElement('div');
  box.className = 'upcoming-stage';

  const heading = document.createElement('h3');
  heading.textContent = `${item.title} is not out yet`;

  const note = document.createElement('p');
  note.textContent = `${upcomingLong}. Stream providers usually list titles only after release.`;

  const actions = document.createElement('div');
  actions.className = 'upcoming-stage-actions';

  if (trailerKey) {
    const trailerBtn = document.createElement('button');
    trailerBtn.type = 'button';
    trailerBtn.className = 'btn btn-accent';
    trailerBtn.textContent = 'Watch Official Trailer';
    trailerBtn.addEventListener('click', () => openTrailerDialog(item.title, trailerKey));
    actions.appendChild(trailerBtn);
  }

  const tryBtn = document.createElement('button');
  tryBtn.type = 'button';
  tryBtn.className = trailerKey ? 'btn' : 'btn btn-accent';
  tryBtn.textContent = 'Try Stream Servers Anyway';
  tryBtn.addEventListener('click', () => renderWatchIframe());
  actions.appendChild(tryBtn);

  box.appendChild(heading);
  box.appendChild(note);
  box.appendChild(actions);
  els.watchStage.appendChild(box);
}

function syncWatchHeaderAndUrl(pushState: boolean): void {
  const item = state.watchItem;
  if (!item) return;

  els.watchHeading.textContent = item.title;
  if (item.mediaType === 'tv') {
    els.watchEpisodePill.hidden = false;
    els.watchEpisodePill.textContent = `S${state.watchSeason} E${state.watchEpisode}`;
    setUrlParams(
      { tv: item.id, s: state.watchSeason, e: state.watchEpisode },
      pushState ? 'push' : 'replace'
    );
  } else {
    els.watchEpisodePill.hidden = true;
    setUrlParams({ movie: item.id }, pushState ? 'push' : 'replace');
  }
}

async function loadWatchEpisodes(seasonNum: number): Promise<void> {
  const item = state.watchItem;
  if (!item || item.mediaType !== 'tv') return;
  const reqId = ++state.episodeReqId;
  els.episodeState.hidden = false;
  els.episodeState.className = 'state-box';
  els.episodeState.textContent = 'Loading episodes...';
  els.episodeGrid.textContent = '';

  try {
    const episodes = await fetchTvSeason(item.id, seasonNum);
    if (reqId !== state.episodeReqId) return;
    state.watchEpisodes = episodes;
    els.episodeState.hidden = true;
    renderEpisodeGrid();
    updateEpisodeNavButtons();
  } catch (err) {
    if (reqId !== state.episodeReqId) return;
    const msg = err instanceof Error ? err.message : 'Request failed';
    els.episodeState.hidden = false;
    els.episodeState.className = 'state-box is-error';
    els.episodeState.textContent = `Could not load season ${seasonNum} (${msg}).`;
  }
}

function renderEpisodeGrid(): void {
  const item = state.watchItem;
  if (!item || item.mediaType !== 'tv') return;
  els.episodeGrid.textContent = '';

  const frag = document.createDocumentFragment();
  state.watchEpisodes.forEach((ep) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'episode-card';
    const active = ep.episode_number === state.watchEpisode;
    if (active) card.classList.add('is-active');

    const thumb = document.createElement('div');
    thumb.className = 'episode-thumb';
    const img = document.createElement('img');
    img.src = ep.still_path ? `${TMDB_IMG}/w300${ep.still_path}` : STILL_FALLBACK;
    img.width = 96;
    img.height = 54;
    img.loading = 'lazy';
    img.alt = '';
    thumb.appendChild(img);

    const info = document.createElement('div');
    info.className = 'episode-info';

    const num = document.createElement('span');
    num.className = 'episode-num';
    num.textContent = `Episode ${ep.episode_number}`;

    const name = document.createElement('span');
    name.className = 'episode-name';
    name.textContent = ep.name || `Episode ${ep.episode_number}`;

    const date = document.createElement('span');
    date.className = 'episode-date';
    date.textContent = ep.air_date || 'Air date TBA';

    info.appendChild(num);
    info.appendChild(name);
    info.appendChild(date);

    card.appendChild(thumb);
    card.appendChild(info);
    card.addEventListener('click', () => {
      state.watchEpisode = ep.episode_number;
      syncWatchHeaderAndUrl(true);
      renderWatchIframe();
      renderEpisodeGrid();
      updateEpisodeNavButtons();
      state.history = upsertHistoryEntry(item, {
        season: state.watchSeason,
        episode: state.watchEpisode,
        server: state.watchServer,
      });
      syncWatchlistAndHistoryUI();
    });

    frag.appendChild(card);
  });

  els.episodeGrid.appendChild(frag);
}

function updateEpisodeNavButtons(): void {
  const seasons = state.watchSeasons;
  const currentSeasonIdx = seasons.findIndex((s) => s.season_number === state.watchSeason);
  const maxEp = state.watchEpisodes.length || seasons[currentSeasonIdx]?.episode_count || 1;
  const hasPrev = state.watchEpisode > 1 || currentSeasonIdx > 0;
  const hasNext =
    state.watchEpisode < maxEp ||
    (currentSeasonIdx !== -1 && currentSeasonIdx < seasons.length - 1);

  els.prevEpBtn.disabled = !hasPrev;
  els.nextEpBtn.disabled = !hasNext;
}

function stepEpisode(delta: -1 | 1): void {
  const item = state.watchItem;
  if (!item || item.mediaType !== 'tv' || els.watchView.hidden) return;

  const seasons = state.watchSeasons;
  const sIdx = seasons.findIndex((s) => s.season_number === state.watchSeason);
  const maxEp = state.watchEpisodes.length || seasons[sIdx]?.episode_count || 1;

  if (delta === 1) {
    if (state.watchEpisode < maxEp) {
      state.watchEpisode += 1;
      syncWatchHeaderAndUrl(true);
      renderWatchIframe();
      renderEpisodeGrid();
      updateEpisodeNavButtons();
    } else if (sIdx !== -1 && sIdx < seasons.length - 1) {
      state.watchSeason = seasons[sIdx + 1].season_number;
      state.watchEpisode = 1;
      els.seasonSelect.value = String(state.watchSeason);
      syncWatchHeaderAndUrl(true);
      renderWatchIframe();
      loadWatchEpisodes(state.watchSeason);
    } else {
      return;
    }
  } else {
    if (state.watchEpisode > 1) {
      state.watchEpisode -= 1;
      syncWatchHeaderAndUrl(true);
      renderWatchIframe();
      renderEpisodeGrid();
      updateEpisodeNavButtons();
    } else if (sIdx > 0) {
      const prevSeason = seasons[sIdx - 1];
      state.watchSeason = prevSeason.season_number;
      state.watchEpisode = Math.max(1, prevSeason.episode_count || 1);
      els.seasonSelect.value = String(state.watchSeason);
      syncWatchHeaderAndUrl(true);
      renderWatchIframe();
      loadWatchEpisodes(state.watchSeason);
    } else {
      return;
    }
  }

  state.history = upsertHistoryEntry(item, {
    season: state.watchSeason,
    episode: state.watchEpisode,
    server: state.watchServer,
  });
  syncWatchlistAndHistoryUI();
}

async function enterWatchMode(
  item: MediaItem,
  season = 1,
  episode = 1,
  serverKey?: string,
  pushUrl = true
): Promise<void> {
  if (item.mediaType === 'person') return;

  const existing = getHistoryEntry(item.id, item.mediaType);
  state.watchItem = item;
  state.watchSeason = item.mediaType === 'tv' ? season || existing?.season || 1 : 1;
  state.watchEpisode = item.mediaType === 'tv' ? episode || existing?.episode || 1 : 1;
  state.watchServer = serverKey || existing?.server || state.preferredServer;

  els.browseView.hidden = true;
  els.watchView.hidden = false;
  showCenterOnSmallScreens();

  syncWatchHeaderAndUrl(pushUrl);
  syncWatchSaveBtn();

  const upcoming = releaseStatus(item);
  if (upcoming) {
    const cachedTrailer =
      state.selectedItem && itemKey(state.selectedItem) === itemKey(item)
        ? state.selectedTrailerKey
        : null;
    renderUpcomingStage(item, upcoming.long, cachedTrailer);
  } else {
    renderWatchIframe();
    state.history = upsertHistoryEntry(item, {
      season: state.watchSeason,
      episode: state.watchEpisode,
      server: state.watchServer,
    });
    syncWatchlistAndHistoryUI();
  }

  if (!state.selectedItem || itemKey(state.selectedItem) !== itemKey(item)) {
    selectItem(item, false);
  }

  els.episodeSection.hidden = item.mediaType !== 'tv' || Boolean(upcoming);
  els.watchRecsSection.hidden = true;
  els.watchRecsGrid.textContent = '';

  try {
    const full = await fetchTitleDetails(item.id, item.mediaType);
    if (!state.watchItem || itemKey(state.watchItem) !== itemKey(item)) return;

    if (upcoming && els.watchStage.querySelector('.upcoming-stage')) {
      const videos = full.videos?.results || [];
      const trailer =
        videos.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ||
        videos.find((v) => v.site === 'YouTube');
      renderUpcomingStage(item, upcoming.long, trailer ? trailer.key : null);
    }

    if (item.mediaType === 'tv' && !upcoming) {
      const seasons = (full.seasons || []).filter((s) => s.season_number > 0 && s.episode_count > 0);
      state.watchSeasons = seasons;
      els.seasonSelect.textContent = '';
      seasons.forEach((s) => {
        const opt = document.createElement('option');
        opt.value = String(s.season_number);
        opt.textContent = s.name || `Season ${s.season_number}`;
        els.seasonSelect.appendChild(opt);
      });
      if (seasons.length && !seasons.some((s) => s.season_number === state.watchSeason)) {
        state.watchSeason = seasons[0].season_number;
      }
      els.seasonSelect.value = String(state.watchSeason);
      await loadWatchEpisodes(state.watchSeason);
    }

    const recs = (full.recommendations?.results || [])
      .slice(0, 12)
      .map((r) => normalizeItem(r, item.mediaType));
    if (recs.length) {
      els.watchRecsSection.hidden = false;
      const frag = document.createDocumentFragment();
      recs.forEach((rec) => frag.appendChild(buildPosterCard(rec, false)));
      els.watchRecsGrid.appendChild(frag);
    }
  } catch {
    /* Non-fatal if recommendations fail while player is active */
  }
}

function leaveWatchMode(updateUrl = true): void {
  if (els.watchView.hidden) return;
  els.watchView.hidden = true;
  els.browseView.hidden = false;
  els.watchStage.textContent = '';
  state.watchItem = null;
  if (updateUrl) {
    setUrlParams(state.query ? { q: state.query } : {}, 'push');
  }
}

/* --- Trailer Modal --- */
function openTrailerDialog(title: string, youtubeKey: string): void {
  els.trailerTitle.textContent = `${title} Trailer`;
  els.trailerStage.textContent = '';
  const frame = document.createElement('iframe');
  frame.src = `https://www.youtube.com/embed/${youtubeKey}?autoplay=1`;
  frame.title = `${title} trailer`;
  frame.allowFullscreen = true;
  frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  els.trailerStage.appendChild(frame);
  els.trailerDialog.showModal();
}

/* --- Surprise Me --- */
async function rollSurprise(): Promise<void> {
  const typeVal = els.surpriseType.value as 'any' | 'movie' | 'tv';
  const genreVal = els.surpriseGenre.value;
  els.surpriseResult.hidden = true;
  els.surpriseState.hidden = false;
  els.surpriseState.className = 'state-box';
  els.surpriseState.textContent = 'Picking a random title from TMDB...';

  try {
    const pick = await pickRandomTitle(typeVal, genreVal);
    if (!pick) {
      els.surpriseState.textContent = 'No titles matched that combination. Try another genre.';
      return;
    }
    state.surprisePick = pick;
    els.surpriseState.hidden = true;
    els.surpriseResult.hidden = false;
    els.surpriseImg.src = posterUrl(pick.posterPath, 'w342');
    els.surpriseImg.alt = `${pick.title} poster`;
    els.surpriseResultTitle.textContent = pick.title;
    els.surpriseResultMeta.textContent = `${mediaLabel(pick.mediaType)} | ${pick.year} | TMDB ${pick.rating}`;
    els.surpriseResultOverview.textContent = pick.overview || 'No synopsis available.';
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Request failed';
    els.surpriseState.className = 'state-box is-error';
    els.surpriseState.textContent = `Could not reach TMDB (${msg}).`;
  }
}

/* --- Initial URL Route --- */
async function applyUrlRoute(): Promise<void> {
  const sp = new URLSearchParams(window.location.search);
  const movieId = sp.get('movie');
  const tvId = sp.get('tv');
  const q = sp.get('q');

  if (movieId || tvId) {
    const type: 'movie' | 'tv' = tvId ? 'tv' : 'movie';
    const id = Number(tvId || movieId);
    const s = Math.max(1, Number(sp.get('s')) || 1);
    const e = Math.max(1, Number(sp.get('e')) || 1);
    if (Number.isFinite(id) && id > 0) {
      try {
        const data = await fetchTitleDetails(id, type);
        const item = normalizeItem(data as unknown as Record<string, unknown>, type);
        await enterWatchMode(item, s, e, state.preferredServer, false);
        return;
      } catch {
        setUrlParams({}, 'replace');
      }
    }
  } else {
    leaveWatchMode(false);
  }

  if (q && q.trim()) {
    state.query = q.trim();
    els.catalogSearchInput.value = state.query;
    els.searchClearBtn.hidden = false;
  }
  loadCatalog(1, false);
}

/* --- Event Bindings --- */
function bindEvents(): void {
  bindThemeListeners(els.themeToggle);
  els.themeToggle.addEventListener('click', () => toggleTheme(els.themeToggle));

  els.brandHomeBtn.addEventListener('click', () => {
    leaveWatchMode(false);
    resetCatalogFilters();
    setUrlParams({}, 'push');
  });

  window.addEventListener('resize', syncPaneTabs);
  window.addEventListener('popstate', () => {
    applyUrlRoute();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-pane-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = (btn.dataset.paneTab || 'catalog') as 'browse' | 'catalog' | 'details';
      if (window.innerWidth >= 640 && window.innerWidth < 1024) {
        state.tabletSide = tab === 'details' ? 'details' : 'browse';
      } else {
        state.mobilePane = tab;
      }
      syncPaneTabs();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.flat-list-main[data-feed]').forEach((btn) => {
    btn.addEventListener('click', () => {
      leaveWatchMode(false);
      state.feed = btn.dataset.feed || 'trending';
      state.query = '';
      state.activeBrand = null;
      state.activeCollection = null;
      state.activePerson = null;
      els.catalogSearchInput.value = '';
      els.searchClearBtn.hidden = true;
      setUrlParams({}, 'replace');
      showCenterOnSmallScreens();
      loadCatalog(1, false);
    });
  });

  els.leftClearWatchlistBtn.addEventListener('click', () => {
    state.watchlist = [];
    clearWatchlistStorage();
    syncWatchlistAndHistoryUI();
  });

  els.watchlistClearBtn.addEventListener('click', () => {
    state.watchlist = [];
    clearWatchlistStorage();
    syncWatchlistAndHistoryUI();
  });

  els.continueClearBtn.addEventListener('click', () => {
    state.history = [];
    clearHistoryStorage();
    syncWatchlistAndHistoryUI();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-chart-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = (btn.dataset.chartType || 'all') as 'all' | 'movie' | 'tv';
      if (next !== state.chartType) loadTopChart(next);
    });
  });

  els.catalogSearchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    leaveWatchMode(false);
    state.activeBrand = null;
    state.activeCollection = null;
    state.activePerson = null;
    state.query = els.catalogSearchInput.value.trim();
    els.searchClearBtn.hidden = !state.query;
    setUrlParams(state.query ? { q: state.query } : {}, 'replace');
    loadCatalog(1, false);
  });

  els.catalogSearchInput.addEventListener('input', () => {
    els.searchClearBtn.hidden = !els.catalogSearchInput.value.trim();
  });

  els.searchClearBtn.addEventListener('click', () => {
    els.catalogSearchInput.value = '';
    els.searchClearBtn.hidden = true;
    if (state.query) {
      state.query = '';
      setUrlParams({}, 'replace');
      loadCatalog(1, false);
    }
    els.catalogSearchInput.focus();
  });

  els.genreSelect.addEventListener('change', () => {
    state.filters.genre = els.genreSelect.value;
    state.activeBrand = null;
    state.activeCollection = null;
    state.activePerson = null;
    if (['watchlist', 'continue', 'networks', 'collections'].includes(state.feed)) {
      state.feed = 'trending';
    }
    loadCatalog(1, false);
  });

  els.filtersToggleBtn.addEventListener('click', () => {
    const open = !els.filterStrip.hidden;
    els.filterStrip.hidden = open;
    els.filtersToggleBtn.setAttribute('aria-expanded', String(!open));
  });

  els.filterType.addEventListener('change', () => {
    state.filters.type = els.filterType.value as SearchFilters['type'];
    state.activeBrand = null;
    state.activeCollection = null;
    state.activePerson = null;
    loadCatalog(1, false);
  });

  els.filterYear.addEventListener('change', () => {
    state.filters.year = els.filterYear.value;
    state.activeBrand = null;
    state.activeCollection = null;
    state.activePerson = null;
    loadCatalog(1, false);
  });

  els.filterSort.addEventListener('change', () => {
    state.filters.sort = els.filterSort.value as SearchFilters['sort'];
    state.activeBrand = null;
    state.activeCollection = null;
    state.activePerson = null;
    loadCatalog(1, false);
  });

  els.filterResetBtn.addEventListener('click', resetCatalogFilters);

  els.loadMoreBtn.addEventListener('click', () => {
    if (state.page < state.totalPages) loadCatalog(state.page + 1, true);
  });

  els.heroPrevBtn.addEventListener('click', () => {
    if (!state.spotlightItems.length) return;
    state.spotlightIndex =
      (state.spotlightIndex - 1 + state.spotlightItems.length) % state.spotlightItems.length;
    renderSpotlight();
  });

  els.heroNextBtn.addEventListener('click', () => {
    if (!state.spotlightItems.length) return;
    state.spotlightIndex = (state.spotlightIndex + 1) % state.spotlightItems.length;
    renderSpotlight();
  });

  els.heroWatchBtn.addEventListener('click', () => {
    const current = state.spotlightItems[state.spotlightIndex];
    if (current) {
      selectItem(current, false);
      enterWatchMode(current, 1, 1, state.preferredServer, true);
    }
  });

  els.heroSaveBtn.addEventListener('click', () => {
    const current = state.spotlightItems[state.spotlightIndex];
    if (current) toggleWatchlist(current);
  });

  els.heroRetryBtn.addEventListener('click', loadSpotlight);

  /* Watch Mode controls */
  els.watchBackBtn.addEventListener('click', () => leaveWatchMode(true));

  els.watchSaveBtn.addEventListener('click', () => {
    if (state.watchItem) toggleWatchlist(state.watchItem);
  });

  els.watchShareBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      els.watchShareBtn.textContent = 'Copied';
      setTimeout(() => {
        els.watchShareBtn.textContent = 'Share Link';
      }, 1800);
    } catch {
      els.watchShareBtn.textContent = 'Copy URL bar';
      setTimeout(() => {
        els.watchShareBtn.textContent = 'Share Link';
      }, 1800);
    }
  });

  els.watchServerButtons.querySelectorAll<HTMLButtonElement>('[data-server-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.serverKey;
      if (!key) return;
      state.watchServer = key;
      state.preferredServer = key;
      savePreferredServer(key);
      els.settingsServerSelect.value = key;
      renderWatchIframe();
      if (state.watchItem) {
        state.history = upsertHistoryEntry(state.watchItem, {
          season: state.watchSeason,
          episode: state.watchEpisode,
          server: key,
        });
        syncWatchlistAndHistoryUI();
      }
    });
  });

  els.watchNextServerBtn.addEventListener('click', () => {
    const currentIdx = SERVERS.findIndex((s) => s.key === state.watchServer);
    const nextServer = SERVERS[(currentIdx + 1) % SERVERS.length];
    state.watchServer = nextServer.key;
    state.preferredServer = nextServer.key;
    savePreferredServer(nextServer.key);
    els.settingsServerSelect.value = nextServer.key;
    renderWatchIframe();
    if (state.watchItem) {
      state.history = upsertHistoryEntry(state.watchItem, {
        season: state.watchSeason,
        episode: state.watchEpisode,
        server: nextServer.key,
      });
      syncWatchlistAndHistoryUI();
    }
  });

  els.seasonSelect.addEventListener('change', () => {
    const nextSeason = Number(els.seasonSelect.value) || 1;
    state.watchSeason = nextSeason;
    state.watchEpisode = 1;
    syncWatchHeaderAndUrl(true);
    renderWatchIframe();
    loadWatchEpisodes(nextSeason);
    if (state.watchItem) {
      state.history = upsertHistoryEntry(state.watchItem, {
        season: state.watchSeason,
        episode: 1,
        server: state.watchServer,
      });
      syncWatchlistAndHistoryUI();
    }
  });

  els.prevEpBtn.addEventListener('click', () => stepEpisode(-1));
  els.nextEpBtn.addEventListener('click', () => stepEpisode(1));

  /* Right Pane controls */
  els.selectedWatchBtn.addEventListener('click', () => {
    if (state.selectedItem) enterWatchMode(state.selectedItem, 1, 1, state.preferredServer, true);
  });

  els.selectedPlayBtn.addEventListener('click', () => {
    if (state.selectedItem) enterWatchMode(state.selectedItem, 1, 1, state.preferredServer, true);
  });

  els.selectedSaveBtn.addEventListener('click', () => {
    if (state.selectedItem) toggleWatchlist(state.selectedItem);
  });

  els.selectedTrailerBtn.addEventListener('click', () => {
    if (state.selectedItem && state.selectedTrailerKey) {
      openTrailerDialog(state.selectedItem.title, state.selectedTrailerKey);
    }
  });

  /* Trailer Modal */
  els.trailerCloseBtn.addEventListener('click', () => els.trailerDialog.close());
  els.trailerDialog.addEventListener('close', () => {
    els.trailerStage.textContent = '';
  });

  /* Settings & Backup Modal */
  els.settingsOpenBtn.addEventListener('click', () => {
    els.settingsServerSelect.value = state.preferredServer;
    els.apikeyInput.value = getCustomTmdbKey();
    els.settingsFeedback.hidden = true;
    applyShowRatings();
    els.settingsDialog.showModal();
  });

  els.settingsCloseBtn.addEventListener('click', () => els.settingsDialog.close());

  els.settingsServerSelect.addEventListener('change', () => {
    state.preferredServer = els.settingsServerSelect.value;
    savePreferredServer(state.preferredServer);
    showSettingsFeedback(`Default server set to ${els.settingsServerSelect.selectedOptions[0]?.textContent || state.preferredServer}.`);
  });

  els.settingsRatingsSwitch.addEventListener('click', () => {
    state.showRatings = !state.showRatings;
    saveShowRatings(state.showRatings);
    applyShowRatings();
    showSettingsFeedback(state.showRatings ? 'Poster ratings enabled.' : 'Poster ratings hidden.');
  });

  els.apikeyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = els.apikeyInput.value.trim();
    setCustomTmdbKey(val);
    showSettingsFeedback(val ? 'Custom TMDB key saved. Reloading feeds.' : 'Using built-in MovieDeck demo key.');
    loadSpotlight();
    loadTopChart(state.chartType);
    loadCatalog(1, false);
  });

  els.apikeyResetBtn.addEventListener('click', () => {
    els.apikeyInput.value = '';
    setCustomTmdbKey('');
    showSettingsFeedback('Reset to built-in MovieDeck demo key. Reloading feeds.');
    loadSpotlight();
    loadTopChart(state.chartType);
    loadCatalog(1, false);
  });

  els.backupExportBtn.addEventListener('click', () => {
    const json = buildBackupPayload();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cinemaniac-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showSettingsFeedback('Backup JSON downloaded.');
  });

  els.backupImportBtn.addEventListener('click', () => {
    els.backupImportInput.click();
  });

  els.backupImportInput.addEventListener('change', async () => {
    const file = els.backupImportInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = importBackupPayload(text);
    els.backupImportInput.value = '';
    if (res.ok) {
      state.watchlist = loadWatchlist();
      state.history = loadHistory();
      const refreshed = loadSettings();
      state.preferredServer = refreshed.preferredServer;
      state.showRatings = refreshed.showRatings;
      els.settingsServerSelect.value = state.preferredServer;
      applyShowRatings();
      syncWatchlistAndHistoryUI();
    }
    showSettingsFeedback(res.message, !res.ok);
  });

  els.settingsClearHistoryBtn.addEventListener('click', () => {
    state.history = [];
    clearHistoryStorage();
    syncWatchlistAndHistoryUI();
    showSettingsFeedback('Continue Watching history cleared.');
  });

  els.settingsClearWatchlistBtn.addEventListener('click', () => {
    state.watchlist = [];
    clearWatchlistStorage();
    syncWatchlistAndHistoryUI();
    showSettingsFeedback('Watchlist cleared.');
  });

  els.settingsResetBtn.addEventListener('click', () => {
    resetAllStorage();
    state.watchlist = [];
    state.history = [];
    state.preferredServer = SERVERS[0].key;
    state.showRatings = true;
    els.settingsServerSelect.value = state.preferredServer;
    els.apikeyInput.value = '';
    applyShowRatings();
    syncWatchlistAndHistoryUI();
    showSettingsFeedback('All local Cinemaniac data reset.');
  });

  /* Surprise Me Modal */
  els.surpriseOpenBtn.addEventListener('click', () => {
    els.surpriseDialog.showModal();
    if (!state.surprisePick) rollSurprise();
  });

  els.surpriseCloseBtn.addEventListener('click', () => els.surpriseDialog.close());
  els.surpriseRollBtn.addEventListener('click', rollSurprise);

  els.surpriseWatchBtn.addEventListener('click', () => {
    if (!state.surprisePick) return;
    els.surpriseDialog.close();
    selectItem(state.surprisePick, false);
    enterWatchMode(state.surprisePick, 1, 1, state.preferredServer, true);
  });

  els.surpriseInspectBtn.addEventListener('click', () => {
    if (!state.surprisePick) return;
    els.surpriseDialog.close();
    selectItem(state.surprisePick, true);
  });

  /* Shortcuts Modal */
  els.shortcutsOpenBtn.addEventListener('click', () => els.shortcutsDialog.showModal());
  els.shortcutsCloseBtn.addEventListener('click', () => els.shortcutsDialog.close());

  /* Provider Progress postMessage listener */
  window.addEventListener('message', (e) => {
    if (!PROGRESS_ORIGINS.includes(e.origin)) return;
    const msg = e.data;
    if (!msg || msg.type !== 'PLAYER_EVENT' || !msg.data || !state.watchItem) return;
    const d = msg.data;
    if (Number(d.tmdbId || d.mtmdbId) !== state.watchItem.id) return;

    if (
      state.watchItem.mediaType === 'tv' &&
      d.season &&
      d.episode &&
      (Number(d.season) !== state.watchSeason || Number(d.episode) !== state.watchEpisode)
    ) {
      state.watchSeason = Number(d.season);
      state.watchEpisode = Number(d.episode);
      syncWatchHeaderAndUrl(false);
      renderEpisodeGrid();
      updateEpisodeNavButtons();
    }

    const now = Date.now();
    const important = d.event === 'pause' || d.event === 'ended' || d.event === 'seeked';
    if (!important && now - state.lastProgressSave < 5000) return;
    if (!(d.duration > 0) || !(d.currentTime >= 0)) return;
    state.lastProgressSave = now;
    state.history = upsertHistoryEntry(state.watchItem, {
      season: state.watchSeason,
      episode: state.watchEpisode,
      server: state.watchServer,
      currentTime: Number(d.currentTime),
      duration: Number(d.duration),
    });
    syncWatchlistAndHistoryUI();
  });

  /* Global Keyboard Shortcuts (/, N, P, ?, Esc) */
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;

    const openDialog = document.querySelector<HTMLDialogElement>('dialog[open]');
    if (e.key === 'Escape') {
      if (!openDialog && !els.watchView.hidden) {
        e.preventDefault();
        leaveWatchMode(true);
      }
      return;
    }

    if (isTypingTarget(e.target) || openDialog) return;

    if (e.key === '/') {
      e.preventDefault();
      if (!els.watchView.hidden) leaveWatchMode(true);
      showCenterOnSmallScreens();
      els.catalogSearchInput.focus();
    } else if (e.key === '?') {
      e.preventDefault();
      els.shortcutsDialog.showModal();
    } else if (e.key === 'n' || e.key === 'N') {
      if (!els.watchView.hidden && state.watchItem?.mediaType === 'tv') {
        e.preventDefault();
        stepEpisode(1);
      }
    } else if (e.key === 'p' || e.key === 'P') {
      if (!els.watchView.hidden && state.watchItem?.mediaType === 'tv') {
        e.preventDefault();
        stepEpisode(-1);
      }
    }
  });

  attachDialogDismiss(els.trailerDialog);
  attachDialogDismiss(els.settingsDialog);
  attachDialogDismiss(els.surpriseDialog);
  attachDialogDismiss(els.shortcutsDialog);
}

/* --- Boot --- */
syncThemeUI(els.themeToggle);
applyShowRatings();
syncPaneTabs();
bindEvents();
syncWatchlistAndHistoryUI();
loadSpotlight();
loadTopChart('all');
applyUrlRoute();
