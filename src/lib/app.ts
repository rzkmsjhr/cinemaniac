import {
  fetchServerAiStatus,
  hasAnyAiKey,
  testAiConnection,
  translateSubtitleCues,
  type ServerAiStatus,
} from './ai';
import {
  BACKDROP_FALLBACK,
  DEFAULT_AI_SETTINGS,
  FEED_TITLES,
  GENRE_NAMES,
  POSTER_FALLBACK,
  PROGRESS_ORIGINS,
  SERVERS,
  STILL_FALLBACK,
  SUBTITLE_LANGUAGES,
  TMDB_IMG,
} from './constants';
import {
  buildBackupPayload,
  clearHistoryStorage,
  clearWatchlistStorage,
  getCustomTmdbKey,
  getHistoryEntry,
  hasSavedAiSettings,
  importBackupPayload,
  loadHistory,
  loadSettings,
  loadSubtitleSyncOffset,
  loadWatchlist,
  removeHistoryEntry,
  resetAllStorage,
  saveAiSettings,
  savePreferredServer,
  saveShowRatings,
  saveSubtitleLang,
  saveSubtitleSyncOffset,
  saveWatchlist,
  setCustomTmdbKey,
  upsertHistoryEntry,
} from './storage';
import {
  fetchSubtitleTrack,
  findActiveSubtitleText,
  formatDurationShort,
  formatOffsetLabel,
  formatTrackOptionLabel,
  getSubtitleDurationSec,
  parseSubtitleText,
  pickBestSubtitleTrack,
  probeSubtitleTracks,
  rankSubtitleTracks,
  searchOnlineSubtitles,
  type SubtitleRankingContext,
} from './subtitles';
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
  AiProvider,
  AiTranslationSettings,
  EpisodeItem,
  HistoryEntry,
  MediaItem,
  OnlineSubtitleTrack,
  SearchFilters,
  SeasonSummary,
  SubtitleCue,
  SubtitleLang,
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
  subtitleLang: settings.subtitleLang,
  watchSubLang: settings.subtitleLang,
  ai: settings.ai,
  serverAiStatus: {
    available: false,
    groqConfigured: false,
    geminiConfigured: false,
  } as ServerAiStatus,
  settingsDraftProvider: settings.ai.provider as AiProvider,
  selectedItem: null as MediaItem | null,
  selectedTrailerKey: null as string | null,
  watchItem: null as MediaItem | null,
  watchImdbId: null as string | null,
  watchTmdbDurationSec: null as number | null,
  watchHistoryDurationSec: 0,
  watchSeason: 1,
  watchEpisode: 1,
  watchServer: settings.preferredServer,
  watchSeasons: [] as SeasonSummary[],
  watchEpisodes: [] as EpisodeItem[],
  lastProgressSave: 0,
  onlineSubTracks: [] as OnlineSubtitleTrack[],
  activeSubTrackId: '',
  localSubLabel: '',
  subSourceCues: [] as SubtitleCue[],
  subCues: [] as SubtitleCue[],
  subVisible: false,
  subOffsetSec: 0,
  subTranslating: false,
  subTranslateAbort: null as AbortController | null,
  subProbeAbort: null as AbortController | null,
  subSearchReqId: 0,
  subTrackReqId: 0,
  subUserManuallySelected: false,
  subAutoRefinedForDuration: false,
  playerTimeSec: 0,
  playerDurationSec: 0,
  playerPlaying: false,
  playerTimePerf: 0,
  playerHasTimeSignal: false,
  subRafId: 0,
  lastRenderedSubText: '',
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
  watchServerSelect: byId<HTMLSelectElement>('watch-server-select'),
  watchSaveBtn: byId<HTMLButtonElement>('watch-save-btn'),
  subLangSelect: byId<HTMLSelectElement>('sub-lang-select'),
  subTrackSelect: byId<HTMLSelectElement>('sub-track-select'),
  subUploadBtn: byId<HTMLButtonElement>('sub-upload-btn'),
  subUploadInput: byId<HTMLInputElement>('sub-upload-input'),
  subTranslateBtn: byId<HTMLButtonElement>('sub-translate-btn'),
  subSyncMinus: byId<HTMLButtonElement>('sub-sync-minus'),
  subSyncReset: byId<HTMLButtonElement>('sub-sync-reset'),
  subSyncPlus: byId<HTMLButtonElement>('sub-sync-plus'),
  subToggleBtn: byId<HTMLButtonElement>('sub-toggle-btn'),
  subToolsToggleBtn: byId<HTMLButtonElement>('sub-tools-toggle-btn'),
  subToolsDrawer: byId<HTMLElement>('sub-tools-drawer'),
  subStatus: byId<HTMLElement>('sub-status'),
  watchStage: byId<HTMLElement>('watch-stage'),
  watchIframeSlot: byId<HTMLElement>('watch-iframe-slot'),
  subOverlay: byId<HTMLElement>('sub-overlay'),
  subOverlayText: byId<HTMLElement>('sub-overlay-text'),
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
  settingsSubLangSelect: byId<HTMLSelectElement>('settings-sub-lang-select'),
  settingsAiAutotranslateSwitch: byId<HTMLButtonElement>('settings-ai-autotranslate-switch'),
  settingsAiEnvStatus: byId<HTMLElement>('settings-ai-env-status'),
  settingsAiProviderGroq: byId<HTMLButtonElement>('settings-ai-provider-groq'),
  settingsAiProviderGemini: byId<HTMLButtonElement>('settings-ai-provider-gemini'),
  settingsGroqFields: byId<HTMLElement>('settings-groq-fields'),
  settingsGroqKey: byId<HTMLInputElement>('settings-groq-key'),
  settingsGroqKeyToggle: byId<HTMLButtonElement>('settings-groq-key-toggle'),
  settingsGroqModel: byId<HTMLSelectElement>('settings-groq-model'),
  settingsGeminiFields: byId<HTMLElement>('settings-gemini-fields'),
  settingsGeminiKey: byId<HTMLInputElement>('settings-gemini-key'),
  settingsGeminiKeyToggle: byId<HTMLButtonElement>('settings-gemini-key-toggle'),
  settingsGeminiModel: byId<HTMLSelectElement>('settings-gemini-model'),
  settingsAiFallbackSwitch: byId<HTMLButtonElement>('settings-ai-fallback-switch'),
  settingsAiSaveBtn: byId<HTMLButtonElement>('settings-ai-save-btn'),
  settingsAiTestBtn: byId<HTMLButtonElement>('settings-ai-test-btn'),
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

function syncAiProviderFieldsUI(): void {
  const isGemini = state.settingsDraftProvider === 'gemini';
  els.settingsAiProviderGroq.setAttribute('aria-pressed', String(!isGemini));
  els.settingsAiProviderGemini.setAttribute('aria-pressed', String(isGemini));
  els.settingsGroqFields.hidden = isGemini;
  els.settingsGeminiFields.hidden = !isGemini;
}

function applySubtitleAndAiSettingsUI(): void {
  els.settingsSubLangSelect.value = state.subtitleLang;
  els.settingsAiAutotranslateSwitch.setAttribute('aria-checked', String(state.ai.autoTranslate));
  els.settingsAiFallbackSwitch.setAttribute('aria-checked', String(state.ai.fallbackEnabled));
  state.settingsDraftProvider = state.ai.provider;
  syncAiProviderFieldsUI();
  els.settingsGroqKey.value = state.ai.groqApiKey;
  els.settingsGroqModel.value = state.ai.groqModel;
  els.settingsGeminiKey.value = state.ai.geminiApiKey;
  els.settingsGeminiModel.value = state.ai.geminiModel;
}

function readAiSettingsFromModal(): AiTranslationSettings {
  return {
    provider: state.settingsDraftProvider,
    groqApiKey: els.settingsGroqKey.value.trim(),
    groqModel: els.settingsGroqModel.value || DEFAULT_AI_SETTINGS.groqModel,
    geminiApiKey: els.settingsGeminiKey.value.trim(),
    geminiModel: els.settingsGeminiModel.value || DEFAULT_AI_SETTINGS.geminiModel,
    fallbackEnabled: els.settingsAiFallbackSwitch.getAttribute('aria-checked') === 'true',
    autoTranslate: els.settingsAiAutotranslateSwitch.getAttribute('aria-checked') === 'true',
  };
}

function syncServerAiStatusUI(): void {
  const s = state.serverAiStatus;
  if (!s.available) {
    els.settingsAiEnvStatus.textContent =
      'Running in static mode. Enter a Groq or Gemini key below.';
    els.settingsGroqKey.placeholder = 'gsk_...';
    els.settingsGeminiKey.placeholder = 'AIzaSy...';
    return;
  }

  const active: string[] = [];
  if (s.groqConfigured) active.push('Groq');
  if (s.geminiConfigured) active.push('Gemini');

  if (active.length) {
    els.settingsAiEnvStatus.textContent = `Server .env keys active: ${active.join(', ')}. Leave key fields blank to use server keys.`;
  } else {
    els.settingsAiEnvStatus.textContent =
      'Server .env has no AI keys yet. Add GROQ_API_KEY or GEMINI_API_KEY in .env, or enter a key below.';
  }

  els.settingsGroqKey.placeholder = s.groqConfigured
    ? 'Using server .env key (optional override)'
    : 'gsk_...';
  els.settingsGeminiKey.placeholder = s.geminiConfigured
    ? 'Using server .env key (optional override)'
    : 'AIzaSy...';
}

async function loadServerAiStatus(): Promise<void> {
  const status = await fetchServerAiStatus();
  state.serverAiStatus = status;

  if (status.available && !hasSavedAiSettings()) {
    state.ai = {
      ...state.ai,
      provider: status.defaultProvider || state.ai.provider,
      groqModel: status.defaultGroqModel || state.ai.groqModel,
      geminiModel: status.defaultGeminiModel || state.ai.geminiModel,
    };
    applySubtitleAndAiSettingsUI();
  }
  syncServerAiStatusUI();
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
  els.watchSaveBtn.textContent = saved ? 'In Watchlist' : 'Add to Watchlist';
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

/* --- Watch Mode (6 Servers, TV Episodes, Progress Resume, Subtitles & AI Sync) --- */
const translationCache = new Map<string, SubtitleCue[]>();

function getTargetLangInfo(code: SubtitleLang) {
  return SUBTITLE_LANGUAGES.find((l) => l.code === code) || SUBTITLE_LANGUAGES[0];
}

function getEffectiveVideoDuration(): { sec: number | null; source: 'stream' | 'tmdb' | 'none' } {
  if (state.playerDurationSec > 60) {
    return { sec: state.playerDurationSec, source: 'stream' };
  }
  if (state.watchTmdbDurationSec && state.watchTmdbDurationSec > 60) {
    return { sec: state.watchTmdbDurationSec, source: 'tmdb' };
  }
  if (state.watchHistoryDurationSec > 60) {
    return { sec: state.watchHistoryDurationSec, source: 'stream' };
  }
  return { sec: null, source: 'none' };
}

function getSubtitleRankingContext(): SubtitleRankingContext {
  const dur = getEffectiveVideoDuration();
  return {
    preferredLang: state.watchSubLang,
    videoDurationSec: dur.sec,
    durationSource: dur.source,
    tmdbRuntimeSec: state.watchTmdbDurationSec,
    mediaType: state.watchItem?.mediaType === 'tv' ? 'tv' : 'movie',
  };
}

function syncActiveEpisodeTmdbDuration(): void {
  if (!state.watchItem || state.watchItem.mediaType !== 'tv') return;
  const ep = state.watchEpisodes.find((item) => item.episode_number === state.watchEpisode);
  state.watchTmdbDurationSec = ep?.runtime && ep.runtime > 0 ? ep.runtime * 60 : null;
}

function supportsLiveSubSync(): boolean {
  return state.watchServer === 'vidfast' || state.watchServer === 'vidlink';
}

function setSubStatus(message: string, isError = false): void {
  if (!message) {
    els.subStatus.hidden = true;
    els.subStatus.textContent = '';
    els.subStatus.className = 'sub-status';
    return;
  }
  els.subStatus.hidden = false;
  els.subStatus.textContent = message;
  els.subStatus.className = isError ? 'sub-status is-error' : 'sub-status';
}

function currentPlayerTimeSec(): number {
  if (!state.playerHasTimeSignal) return 0;
  if (!state.playerPlaying) return state.playerTimeSec;
  return state.playerTimeSec + Math.max(0, (performance.now() - state.playerTimePerf) / 1000);
}

function stopSubRenderLoop(): void {
  if (state.subRafId) {
    cancelAnimationFrame(state.subRafId);
    state.subRafId = 0;
  }
}

function refreshActiveSubtitleCue(): void {
  if (els.watchView.hidden || !state.subVisible || !state.subCues.length || !state.playerHasTimeSignal) {
    if (state.lastRenderedSubText !== '') {
      els.subOverlayText.textContent = '';
      state.lastRenderedSubText = '';
    }
    return;
  }
  const text = findActiveSubtitleText(state.subCues, currentPlayerTimeSec(), state.subOffsetSec);
  if (text !== state.lastRenderedSubText) {
    els.subOverlayText.textContent = text;
    state.lastRenderedSubText = text;
  }
}

function tickSubRenderLoop(): void {
  if (els.watchView.hidden || !state.subVisible || !state.subCues.length) {
    state.subRafId = 0;
    return;
  }
  refreshActiveSubtitleCue();
  state.subRafId = requestAnimationFrame(tickSubRenderLoop);
}

function startSubRenderLoop(): void {
  stopSubRenderLoop();
  if (!els.watchView.hidden && state.subVisible && state.subCues.length > 0) {
    state.subRafId = requestAnimationFrame(tickSubRenderLoop);
  }
}

function getCurrentSyncStorageKey(): string | null {
  const item = state.watchItem;
  if (!item || item.mediaType === 'person') return null;
  if (item.mediaType === 'tv') {
    return `tv-${item.id}-s${state.watchSeason}-e${state.watchEpisode}`;
  }
  return `movie-${item.id}`;
}

function syncSubtitleControlsUI(): void {
  els.subLangSelect.value = state.watchSubLang;

  const hasCues = state.subCues.length > 0;
  const formattedSync = formatOffsetLabel(state.subOffsetSec);
  const modified = state.subOffsetSec !== 0;

  els.subSyncMinus.disabled = !hasCues;
  els.subSyncPlus.disabled = !hasCues;
  els.subSyncReset.textContent = formattedSync;
  els.subSyncReset.disabled = !hasCues || !modified;
  els.subSyncReset.classList.toggle('is-modified', modified);
  els.subSyncReset.setAttribute(
    'aria-label',
    modified
      ? `Sync offset ${formattedSync}, click to reset to 0.00s`
      : 'Subtitle sync offset 0.00s'
  );

  els.subToggleBtn.disabled = !hasCues;
  els.subToggleBtn.setAttribute('aria-pressed', String(state.subVisible && hasCues));
  els.subTranslateBtn.disabled = state.subSourceCues.length === 0 || state.subTranslating;
  els.subTranslateBtn.textContent = state.subTranslating ? 'Translating...' : 'AI Translate';

  const showOverlay = !els.watchView.hidden && state.subVisible && hasCues;
  els.subOverlay.hidden = !showOverlay;
  if (!showOverlay) {
    els.subOverlayText.textContent = '';
    state.lastRenderedSubText = '';
    stopSubRenderLoop();
  } else {
    startSubRenderLoop();
  }
}

function adjustSubOffset(deltaSec: number | null): void {
  const next =
    deltaSec === null
      ? 0
      : Math.max(-30, Math.min(30, Number((state.subOffsetSec + deltaSec).toFixed(2))));
  state.subOffsetSec = Object.is(next, -0) ? 0 : next;
  const syncKey = getCurrentSyncStorageKey();
  if (syncKey) {
    saveSubtitleSyncOffset(syncKey, state.subOffsetSec);
  }
  syncSubtitleControlsUI();
  refreshActiveSubtitleCue();
}

function populateSubTrackSelect(tracks: OnlineSubtitleTrack[], localLabel = ''): void {
  els.subTrackSelect.textContent = '';

  const offOpt = document.createElement('option');
  offOpt.value = '';
  offOpt.textContent = 'Off (player CC)';
  els.subTrackSelect.appendChild(offOpt);

  if (localLabel) {
    const localOpt = document.createElement('option');
    localOpt.value = 'local';
    localOpt.textContent = localLabel;
    els.subTrackSelect.appendChild(localOpt);
  }

  for (const t of tracks) {
    const opt = document.createElement('option');
    opt.value = t.id;
    opt.textContent = formatTrackOptionLabel(t);
    els.subTrackSelect.appendChild(opt);
  }

  els.subTrackSelect.value = state.activeSubTrackId;
}

function setSubToolsOpen(open: boolean): void {
  els.subToolsDrawer.hidden = !open;
  els.subToolsToggleBtn.setAttribute('aria-expanded', String(open));
}

function resetWatchSubtitles(keepLang = true): void {
  if (state.subTranslateAbort) {
    state.subTranslateAbort.abort();
    state.subTranslateAbort = null;
  }
  if (state.subProbeAbort) {
    state.subProbeAbort.abort();
    state.subProbeAbort = null;
  }
  state.subTranslating = false;
  state.subSearchReqId += 1;
  state.subTrackReqId += 1;
  state.onlineSubTracks = [];
  state.activeSubTrackId = '';
  state.localSubLabel = '';
  state.subSourceCues = [];
  state.subCues = [];
  state.subVisible = false;
  state.subUserManuallySelected = false;
  state.subAutoRefinedForDuration = false;
  const syncKey = getCurrentSyncStorageKey();
  state.subOffsetSec = syncKey ? loadSubtitleSyncOffset(syncKey) : 0;
  state.playerTimeSec = 0;
  state.playerDurationSec = 0;
  state.playerPlaying = false;
  state.playerTimePerf = 0;
  state.playerHasTimeSignal = false;
  if (!keepLang) {
    state.watchSubLang = state.subtitleLang;
  }
  setSubToolsOpen(false);
  populateSubTrackSelect([]);
  setSubStatus('');
  syncSubtitleControlsUI();
}

function findNearestCueIndex(cues: SubtitleCue[], timeSec: number): number {
  if (!cues.length || timeSec <= 0) return 0;
  for (let i = 0; i < cues.length; i++) {
    if (cues[i].end >= timeSec) return i;
  }
  return 0;
}

function getSubCacheKey(trackId: string, targetLang: SubtitleLang): string {
  const media = state.watchItem ? itemKey(state.watchItem) : 'none';
  return `${media}:${state.watchSeason}:${state.watchEpisode}:${trackId}:${targetLang}`;
}

async function runAiSubtitleTranslation(autoTriggered: boolean): Promise<void> {
  if (!state.subSourceCues.length) return;
  const langInfo = getTargetLangInfo(state.watchSubLang);

  if (!hasAnyAiKey(state.ai, state.serverAiStatus)) {
    setSubStatus(
      `Add GROQ_API_KEY or GEMINI_API_KEY in .env (or Settings) to translate to ${langInfo.label}.`,
      !autoTriggered
    );
    return;
  }

  const cacheKey = getSubCacheKey(state.activeSubTrackId || 'local', state.watchSubLang);
  const cached = translationCache.get(cacheKey);
  if (cached && cached.length) {
    state.subCues = cached;
    state.subVisible = true;
    syncSubtitleControlsUI();
    refreshActiveSubtitleCue();
    setSubStatus(`AI translated to ${langInfo.label} (cached).`);
    return;
  }

  if (state.subTranslateAbort) {
    state.subTranslateAbort.abort();
  }
  const abortController = new AbortController();
  state.subTranslateAbort = abortController;
  state.subTranslating = true;
  syncSubtitleControlsUI();

  const total = state.subSourceCues.length;
  setSubStatus(`Translating ${total} lines to ${langInfo.label}...`);

  try {
    const startCueIndex = state.playerHasTimeSignal
      ? findNearestCueIndex(state.subSourceCues, currentPlayerTimeSec())
      : 0;

    const finalCues = await translateSubtitleCues(state.subSourceCues, langInfo.aiName, state.ai, {
      startCueIndex,
      serverAvailable: state.serverAiStatus.available,
      signal: abortController.signal,
      onProgress: (done, totalCount, updatedCues) => {
        if (abortController.signal.aborted) return;
        state.subCues = updatedCues;
        if (supportsLiveSubSync()) {
          state.subVisible = true;
        }
        syncSubtitleControlsUI();
        refreshActiveSubtitleCue();
        setSubStatus(`Translating to ${langInfo.label} (${done}/${totalCount} lines)...`);
      },
    });

    if (abortController.signal.aborted) return;
    translationCache.set(cacheKey, finalCues);
    state.subCues = finalCues;
    if (supportsLiveSubSync()) {
      state.subVisible = true;
    }
    state.subTranslating = false;
    state.subTranslateAbort = null;
    syncSubtitleControlsUI();
    refreshActiveSubtitleCue();
    setSubStatus(
      `AI translated ${finalCues.length} lines to ${langInfo.label}.${
        supportsLiveSubSync()
          ? ' Turn off player CC to avoid double captions.'
          : ' Switch to VidFast or VidLink for live overlay sync.'
      }`
    );
  } catch (err) {
    if (abortController.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return;
    }
    state.subTranslating = false;
    state.subTranslateAbort = null;
    syncSubtitleControlsUI();
    const msg = err instanceof Error ? err.message : 'Translation failed.';
    setSubStatus(`AI translation failed: ${msg}`, true);
  }
}

async function selectOnlineTrack(
  track: OnlineSubtitleTrack,
  allowAutoTranslate: boolean,
  autoMatched = false
): Promise<void> {
  if (state.subTranslateAbort) {
    state.subTranslateAbort.abort();
    state.subTranslateAbort = null;
    state.subTranslating = false;
  }

  const reqId = ++state.subTrackReqId;
  state.activeSubTrackId = track.id;
  els.subTrackSelect.value = track.id;
  setSubStatus(`Loading ${track.label}...`);

  try {
    const cues = await fetchSubtitleTrack(track.url);
    if (reqId !== state.subTrackReqId) return;

    track.cueCount = cues.length;
    track.durationSec = getSubtitleDurationSec(cues);

    if (!cues.length) {
      state.subSourceCues = [];
      state.subCues = [];
      state.subVisible = false;
      populateSubTrackSelect(state.onlineSubTracks, state.localSubLabel);
      syncSubtitleControlsUI();
      setSubStatus('Selected subtitle file contained no readable cues.', true);
      return;
    }

    state.subSourceCues = cues;
    state.subCues = cues;
    const syncKey = getCurrentSyncStorageKey();
    state.subOffsetSec = syncKey ? loadSubtitleSyncOffset(syncKey) : 0;
    state.subVisible = supportsLiveSubSync();
    populateSubTrackSelect(state.onlineSubTracks, state.localSubLabel);
    syncSubtitleControlsUI();
    refreshActiveSubtitleCue();

    const subLen = track.durationSec ? formatDurationShort(track.durationSec) : '';
    const vidDur = getEffectiveVideoDuration();
    const lengthDetail = [
      subLen ? `subs ${subLen}` : '',
      vidDur.sec ? `video ${formatDurationShort(vidDur.sec)}` : '',
      `${cues.length} lines`,
    ]
      .filter(Boolean)
      .join(', ');

    const targetLang = getTargetLangInfo(state.watchSubLang);
    if (track.langCode !== state.watchSubLang && state.watchSubLang !== 'en') {
      if (allowAutoTranslate && state.ai.autoTranslate && hasAnyAiKey(state.ai, state.serverAiStatus)) {
        await runAiSubtitleTranslation(true);
        return;
      }
      if (!hasAnyAiKey(state.ai, state.serverAiStatus)) {
        setSubStatus(
          `No ${targetLang.label} track found. Loaded ${track.label} (${lengthDetail}). Add GROQ_API_KEY or GEMINI_API_KEY in .env (or Settings) to auto-translate.`
        );
        return;
      }
      setSubStatus(
        `${autoMatched ? 'Best match' : 'Loaded'} ${track.label} (${lengthDetail}). Click AI Translate to convert to ${targetLang.label}.`
      );
      return;
    }

    setSubStatus(
      `${autoMatched ? 'Best match' : 'Loaded'} ${track.label} (${lengthDetail}).${
        supportsLiveSubSync()
          ? ''
          : ' Switch to VidFast or VidLink for live overlay sync.'
      }`
    );
  } catch (err) {
    if (reqId !== state.subTrackReqId) return;
    const msg = err instanceof Error ? err.message : 'Download failed';
    setSubStatus(`Could not load subtitle (${msg}).`, true);
  }
}

async function probeAndSelectBestSubtitle(autoSelect: boolean, reqId: number): Promise<void> {
  const initialRanked = rankSubtitleTracks(state.onlineSubTracks, getSubtitleRankingContext());
  state.onlineSubTracks = initialRanked;
  populateSubTrackSelect(initialRanked, state.localSubLabel);

  if (!initialRanked.length) {
    setSubStatus('No English or Indonesian subtitles found online. Upload a .srt or .vtt file instead.');
    return;
  }

  const langTracks = initialRanked.filter((t) => t.langCode === state.watchSubLang);
  const enTracks = initialRanked.filter((t) => t.langCode === 'en');
  const candidates = langTracks.length
    ? langTracks.slice(0, 10)
    : enTracks.length
      ? enTracks.slice(0, 8)
      : initialRanked.slice(0, 8);

  const needsProbe = candidates.some(
    (t) => t.durationSec === undefined || t.cueCount === undefined
  );
  if (needsProbe) {
    const probeAbort = new AbortController();
    state.subProbeAbort = probeAbort;
    setSubStatus(`Checking lengths of ${candidates.length} subtitle tracks...`);

    await probeSubtitleTracks(candidates, probeAbort.signal);
    if (reqId !== state.subSearchReqId || probeAbort.signal.aborted) return;
    state.subProbeAbort = null;

    const ranked = rankSubtitleTracks(state.onlineSubTracks, getSubtitleRankingContext());
    state.onlineSubTracks = ranked;
    populateSubTrackSelect(ranked, state.localSubLabel);
  }

  if (autoSelect) {
    const pick = pickBestSubtitleTrack(state.onlineSubTracks, state.watchSubLang);
    if (pick) {
      await selectOnlineTrack(pick, true, true);
    }
  } else {
    setSubStatus(`Found ${state.onlineSubTracks.length} subtitle tracks, sorted by best length match.`);
  }
}

async function loadOnlineSubtitlesForWatch(autoSelect: boolean): Promise<void> {
  const item = state.watchItem;
  if (!item || item.mediaType === 'person') return;
  if (!state.watchImdbId) {
    setSubStatus('No IMDb ID available for online subtitle search. You can upload a .srt or .vtt file.');
    return;
  }

  if (state.subProbeAbort) {
    state.subProbeAbort.abort();
    state.subProbeAbort = null;
  }

  const reqId = ++state.subSearchReqId;
  setSubStatus('Searching online subtitles...');

  try {
    const rawTracks = await searchOnlineSubtitles(
      state.watchImdbId,
      item.mediaType,
      state.watchSeason,
      state.watchEpisode
    );
    if (reqId !== state.subSearchReqId) return;

    state.onlineSubTracks = rawTracks;
    await probeAndSelectBestSubtitle(autoSelect, reqId);
  } catch (err) {
    if (reqId !== state.subSearchReqId) return;
    state.subProbeAbort = null;
    const msg = err instanceof Error ? err.message : 'Request failed';
    setSubStatus(`Online subtitle search failed (${msg}). You can still upload a local file.`, true);
  }
}

function getEmbedUrlForWatch(): string {
  const item = state.watchItem;
  if (!item || item.mediaType === 'person') return '';
  const srv = SERVERS.find((s) => s.key === state.watchServer) || SERVERS[0];
  let url =
    item.mediaType === 'tv'
      ? srv.tv(item.id, state.watchSeason, state.watchEpisode)
      : srv.movie(item.id);

  if (srv.key === 'vidfast') {
    url += '&sub=off';
  }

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
  els.watchIframeSlot.textContent = '';

  state.playerTimeSec = 0;
  state.playerDurationSec = 0;
  state.playerPlaying = false;
  state.playerTimePerf = 0;
  state.playerHasTimeSignal = false;
  state.subAutoRefinedForDuration = false;
  state.lastRenderedSubText = '';
  els.subOverlayText.textContent = '';

  const frame = document.createElement('iframe');
  frame.src = url;
  frame.title = `${item.title} stream`;
  frame.allowFullscreen = true;
  frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
  frame.referrerPolicy = 'origin';
  els.watchIframeSlot.appendChild(frame);

  els.watchServerSelect.value = state.watchServer;

  if (state.subCues.length > 0 && !supportsLiveSubSync()) {
    setSubStatus('Switched server. Live subtitle overlay sync is only available on VidFast and VidLink.');
  }
  syncSubtitleControlsUI();
}

function renderUpcomingStage(item: MediaItem, upcomingLong: string, trailerKey: string | null): void {
  els.watchServerSelect.value = state.watchServer;
  els.watchIframeSlot.textContent = '';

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
  els.watchIframeSlot.appendChild(box);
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
    syncActiveEpisodeTmdbDuration();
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
      state.watchHistoryDurationSec = 0;
      syncActiveEpisodeTmdbDuration();
      syncWatchHeaderAndUrl(true);
      resetWatchSubtitles(true);
      renderWatchIframe();
      renderEpisodeGrid();
      updateEpisodeNavButtons();
      if (state.watchImdbId) loadOnlineSubtitlesForWatch(true);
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
      state.watchHistoryDurationSec = 0;
      syncActiveEpisodeTmdbDuration();
      syncWatchHeaderAndUrl(true);
      resetWatchSubtitles(true);
      renderWatchIframe();
      renderEpisodeGrid();
      updateEpisodeNavButtons();
      if (state.watchImdbId) loadOnlineSubtitlesForWatch(true);
    } else if (sIdx !== -1 && sIdx < seasons.length - 1) {
      state.watchSeason = seasons[sIdx + 1].season_number;
      state.watchEpisode = 1;
      state.watchHistoryDurationSec = 0;
      state.watchTmdbDurationSec = null;
      els.seasonSelect.value = String(state.watchSeason);
      syncWatchHeaderAndUrl(true);
      resetWatchSubtitles(true);
      renderWatchIframe();
      void loadWatchEpisodes(state.watchSeason).then(() => {
        if (state.watchImdbId) loadOnlineSubtitlesForWatch(true);
      });
    } else {
      return;
    }
  } else {
    if (state.watchEpisode > 1) {
      state.watchEpisode -= 1;
      state.watchHistoryDurationSec = 0;
      syncActiveEpisodeTmdbDuration();
      syncWatchHeaderAndUrl(true);
      resetWatchSubtitles(true);
      renderWatchIframe();
      renderEpisodeGrid();
      updateEpisodeNavButtons();
      if (state.watchImdbId) loadOnlineSubtitlesForWatch(true);
    } else if (sIdx > 0) {
      const prevSeason = seasons[sIdx - 1];
      state.watchSeason = prevSeason.season_number;
      state.watchEpisode = Math.max(1, prevSeason.episode_count || 1);
      state.watchHistoryDurationSec = 0;
      state.watchTmdbDurationSec = null;
      els.seasonSelect.value = String(state.watchSeason);
      syncWatchHeaderAndUrl(true);
      resetWatchSubtitles(true);
      renderWatchIframe();
      void loadWatchEpisodes(state.watchSeason).then(() => {
        if (state.watchImdbId) loadOnlineSubtitlesForWatch(true);
      });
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
  state.watchImdbId = null;
  state.watchTmdbDurationSec = null;
  state.watchSeason = item.mediaType === 'tv' ? season || existing?.season || 1 : 1;
  state.watchEpisode = item.mediaType === 'tv' ? episode || existing?.episode || 1 : 1;
  state.watchServer = serverKey || existing?.server || state.preferredServer;
  const sameHistoryEpisode =
    existing &&
    existing.duration > 60 &&
    (item.mediaType === 'movie' ||
      (existing.season === state.watchSeason && existing.episode === state.watchEpisode));
  state.watchHistoryDurationSec = sameHistoryEpisode ? existing.duration : 0;

  els.browseView.hidden = true;
  els.watchView.hidden = false;
  showCenterOnSmallScreens();
  resetWatchSubtitles(false);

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

    state.watchImdbId = full.imdb_id || full.external_ids?.imdb_id || null;
    if (item.mediaType === 'movie') {
      state.watchTmdbDurationSec = full.runtime && full.runtime > 0 ? full.runtime * 60 : null;
    }

    if (upcoming && els.watchIframeSlot.querySelector('.upcoming-stage')) {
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

    if (!upcoming) {
      loadOnlineSubtitlesForWatch(true);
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

function getFullscreenElement(): Element | null {
  return (
    document.fullscreenElement ||
    (document as unknown as { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ||
    null
  );
}

function exitAnyFullscreen(): void {
  const exit =
    document.exitFullscreen ||
    (document as unknown as { webkitExitFullscreen?: () => Promise<void> }).webkitExitFullscreen;
  if (typeof exit === 'function') {
    Promise.resolve(exit.call(document)).catch(() => {});
  }
}

function requestStageFullscreen(): Promise<void> {
  const el = els.watchStage as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    if (typeof el.requestFullscreen === 'function') {
      return Promise.resolve(el.requestFullscreen());
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      return Promise.resolve(el.webkitRequestFullscreen());
    }
    return Promise.reject(new Error('Fullscreen API unavailable'));
  } catch (err) {
    return Promise.reject(err);
  }
}

let fsAttemptAt = 0;
let fsFallbackTimer = 0;

function clearFsFallbackTimer(): void {
  if (fsFallbackTimer) {
    window.clearTimeout(fsFallbackTimer);
    fsFallbackTimer = 0;
  }
}

function isStageFullscreen(): boolean {
  return (
    getFullscreenElement() === els.watchStage ||
    els.watchStage.classList.contains('is-fs-fallback')
  );
}

function enterFallbackFullscreen(): void {
  clearFsFallbackTimer();
  fsAttemptAt = 0;
  els.watchStage.classList.add('is-fs-fallback');
  refreshActiveSubtitleCue();
}

function exitFallbackFullscreen(): void {
  clearFsFallbackTimer();
  fsAttemptAt = 0;
  els.watchStage.classList.remove('is-fs-fallback');
  refreshActiveSubtitleCue();
}

function toggleStageFullscreen(): void {
  if (isStageFullscreen()) {
    exitFallbackFullscreen();
    if (getFullscreenElement() === els.watchStage) {
      exitAnyFullscreen();
    }
    return;
  }

  if (document.fullscreenEnabled === false) {
    enterFallbackFullscreen();
    return;
  }

  clearFsFallbackTimer();
  const attemptStamp = performance.now();
  fsAttemptAt = attemptStamp;

  fsFallbackTimer = window.setTimeout(() => {
    fsFallbackTimer = 0;
    if (
      fsAttemptAt === attemptStamp &&
      getFullscreenElement() !== els.watchStage &&
      !els.watchStage.classList.contains('is-fs-fallback') &&
      !els.watchView.hidden
    ) {
      enterFallbackFullscreen();
    }
  }, 250);

  requestStageFullscreen().catch(() => {
    if (fsAttemptAt === attemptStamp && !els.watchView.hidden) {
      enterFallbackFullscreen();
    }
  });
}

function leaveWatchMode(updateUrl = true): void {
  if (els.watchView.hidden) return;
  exitFallbackFullscreen();
  if (getFullscreenElement() === els.watchStage) {
    exitAnyFullscreen();
  }
  resetWatchSubtitles(true);
  els.watchView.hidden = true;
  els.browseView.hidden = false;
  els.watchIframeSlot.textContent = '';
  state.watchItem = null;
  state.watchImdbId = null;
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

  const handleFullscreenChange = (): void => {
    const fsEl = getFullscreenElement();
    if (fsEl === els.watchStage) {
      clearFsFallbackTimer();
      fsAttemptAt = 0;
      els.watchStage.classList.remove('is-fs-fallback');
      refreshActiveSubtitleCue();
      return;
    }

    if (!fsEl && fsAttemptAt > 0 && performance.now() - fsAttemptAt < 500 && !els.watchView.hidden) {
      enterFallbackFullscreen();
      return;
    }

    const iframe = els.watchIframeSlot.querySelector('iframe');
    if (iframe && fsEl === iframe && state.subVisible && state.subCues.length > 0) {
      requestStageFullscreen().catch(() => {
        setSubStatus(
          'Player fullscreen hides custom subtitles. Press F for fullscreen so subtitles stay visible.'
        );
      });
    }
    refreshActiveSubtitleCue();
  };

  const handleFullscreenError = (): void => {
    if (fsAttemptAt > 0 && !els.watchView.hidden) {
      enterFallbackFullscreen();
    }
  };

  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
  document.addEventListener('fullscreenerror', handleFullscreenError);
  document.addEventListener('webkitfullscreenerror', handleFullscreenError);

  els.watchSaveBtn.addEventListener('click', () => {
    if (state.watchItem) toggleWatchlist(state.watchItem);
  });

  els.watchServerSelect.addEventListener('change', () => {
    const key = els.watchServerSelect.value;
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

  els.subToolsToggleBtn.addEventListener('click', () => {
    setSubToolsOpen(els.subToolsDrawer.hidden);
  });

  els.seasonSelect.addEventListener('change', () => {
    const nextSeason = Number(els.seasonSelect.value) || 1;
    state.watchSeason = nextSeason;
    state.watchEpisode = 1;
    state.watchHistoryDurationSec = 0;
    state.watchTmdbDurationSec = null;
    syncWatchHeaderAndUrl(true);
    resetWatchSubtitles(true);
    renderWatchIframe();
    void loadWatchEpisodes(nextSeason).then(() => {
      if (state.watchImdbId) loadOnlineSubtitlesForWatch(true);
    });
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

  /* Subtitle Override, Syncer & AI Translation controls */
  els.subLangSelect.addEventListener('change', () => {
    const lang = (els.subLangSelect.value === 'id' ? 'id' : 'en') as SubtitleLang;
    state.watchSubLang = lang;
    state.subUserManuallySelected = false;

    if (state.onlineSubTracks.length > 0) {
      if (state.subProbeAbort) {
        state.subProbeAbort.abort();
        state.subProbeAbort = null;
      }
      const reqId = ++state.subSearchReqId;
      void probeAndSelectBestSubtitle(true, reqId);
      return;
    }

    if (state.watchImdbId) {
      void loadOnlineSubtitlesForWatch(true);
      return;
    }

    if (state.subSourceCues.length > 0 && lang !== 'en') {
      const targetInfo = getTargetLangInfo(lang);
      setSubStatus(`Target language set to ${targetInfo.label}. Click AI Translate.`);
    }
  });

  els.subTrackSelect.addEventListener('change', () => {
    state.subUserManuallySelected = true;
    const val = els.subTrackSelect.value;
    if (!val) {
      if (state.subTranslateAbort) {
        state.subTranslateAbort.abort();
        state.subTranslateAbort = null;
        state.subTranslating = false;
      }
      state.activeSubTrackId = '';
      state.subVisible = false;
      syncSubtitleControlsUI();
      setSubStatus('Subtitle overlay turned off.');
      return;
    }
    if (val === 'local' && state.subSourceCues.length > 0) {
      state.activeSubTrackId = 'local';
      state.subCues = state.subSourceCues;
      state.subVisible = supportsLiveSubSync();
      syncSubtitleControlsUI();
      refreshActiveSubtitleCue();
      return;
    }
    const track = state.onlineSubTracks.find((t) => t.id === val);
    if (track) {
      selectOnlineTrack(track, false, false);
    }
  });

  els.subUploadBtn.addEventListener('click', () => {
    els.subUploadInput.click();
  });

  els.subUploadInput.addEventListener('change', async () => {
    const file = els.subUploadInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const cues = parseSubtitleText(text);
      els.subUploadInput.value = '';
      if (!cues.length) {
        setSubStatus('Uploaded file contained no valid SRT or VTT cues.', true);
        return;
      }
      if (state.subTranslateAbort) {
        state.subTranslateAbort.abort();
        state.subTranslateAbort = null;
        state.subTranslating = false;
      }
      state.subUserManuallySelected = true;
      state.localSubLabel = `Local: ${file.name}`;
      state.activeSubTrackId = 'local';
      state.subSourceCues = cues;
      state.subCues = cues;
      const syncKey = getCurrentSyncStorageKey();
      state.subOffsetSec = syncKey ? loadSubtitleSyncOffset(syncKey) : 0;
      state.subVisible = true;
      populateSubTrackSelect(state.onlineSubTracks, state.localSubLabel);
      syncSubtitleControlsUI();
      refreshActiveSubtitleCue();
      const subLen = getSubtitleDurationSec(cues);
      const vidDur = getEffectiveVideoDuration();
      const detail = [
        subLen > 0 ? `subs ${formatDurationShort(subLen)}` : '',
        vidDur.sec ? `video ${formatDurationShort(vidDur.sec)}` : '',
        `${cues.length} lines`,
      ]
        .filter(Boolean)
        .join(', ');
      setSubStatus(
        `Loaded ${file.name} (${detail}).${
          supportsLiveSubSync()
            ? ''
            : ' Switch to VidFast or VidLink for live overlay sync.'
        }`
      );
    } catch {
      els.subUploadInput.value = '';
      setSubStatus('Could not read uploaded subtitle file.', true);
    }
  });

  els.subTranslateBtn.addEventListener('click', () => {
    runAiSubtitleTranslation(false);
  });

  els.subSyncMinus.addEventListener('click', () => adjustSubOffset(-0.25));
  els.subSyncReset.addEventListener('click', () => adjustSubOffset(null));
  els.subSyncPlus.addEventListener('click', () => adjustSubOffset(0.25));

  els.subToggleBtn.addEventListener('click', () => {
    if (!state.subCues.length) return;
    state.subVisible = !state.subVisible;
    syncSubtitleControlsUI();
    refreshActiveSubtitleCue();
  });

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
    applySubtitleAndAiSettingsUI();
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

  els.settingsSubLangSelect.addEventListener('change', () => {
    const lang = (els.settingsSubLangSelect.value === 'id' ? 'id' : 'en') as SubtitleLang;
    state.subtitleLang = lang;
    state.watchSubLang = lang;
    saveSubtitleLang(lang);
    els.subLangSelect.value = lang;
    const info = getTargetLangInfo(lang);
    showSettingsFeedback(`Default subtitle language set to ${info.label}.`);
  });

  els.settingsAiAutotranslateSwitch.addEventListener('click', () => {
    const next = els.settingsAiAutotranslateSwitch.getAttribute('aria-checked') !== 'true';
    els.settingsAiAutotranslateSwitch.setAttribute('aria-checked', String(next));
    state.ai = { ...state.ai, autoTranslate: next };
    saveAiSettings(state.ai);
    showSettingsFeedback(
      next ? 'Automatic AI subtitle translation enabled.' : 'Automatic AI subtitle translation disabled.'
    );
  });

  els.settingsAiProviderGroq.addEventListener('click', () => {
    state.settingsDraftProvider = 'groq';
    syncAiProviderFieldsUI();
  });

  els.settingsAiProviderGemini.addEventListener('click', () => {
    state.settingsDraftProvider = 'gemini';
    syncAiProviderFieldsUI();
  });

  els.settingsGroqKeyToggle.addEventListener('click', () => {
    const show = els.settingsGroqKey.type === 'password';
    els.settingsGroqKey.type = show ? 'text' : 'password';
    els.settingsGroqKeyToggle.textContent = show ? 'Hide' : 'Show';
  });

  els.settingsGeminiKeyToggle.addEventListener('click', () => {
    const show = els.settingsGeminiKey.type === 'password';
    els.settingsGeminiKey.type = show ? 'text' : 'password';
    els.settingsGeminiKeyToggle.textContent = show ? 'Hide' : 'Show';
  });

  els.settingsAiFallbackSwitch.addEventListener('click', () => {
    const next = els.settingsAiFallbackSwitch.getAttribute('aria-checked') !== 'true';
    els.settingsAiFallbackSwitch.setAttribute('aria-checked', String(next));
  });

  els.settingsAiSaveBtn.addEventListener('click', () => {
    state.ai = readAiSettingsFromModal();
    saveAiSettings(state.ai);
    showSettingsFeedback(
      `AI translation settings saved (${state.ai.provider === 'gemini' ? 'Google Gemini' : 'Groq'}).`
    );
  });

  els.settingsAiTestBtn.addEventListener('click', async () => {
    const draft = readAiSettingsFromModal();
    const apiKey = draft.provider === 'gemini' ? draft.geminiApiKey : draft.groqApiKey;
    const model = draft.provider === 'gemini' ? draft.geminiModel : draft.groqModel;
    els.settingsAiTestBtn.disabled = true;
    els.settingsAiTestBtn.textContent = 'Testing...';
    try {
      const result = await testAiConnection(
        draft.provider,
        apiKey,
        model,
        state.serverAiStatus.available
      );
      state.ai = draft;
      saveAiSettings(draft);
      const label = draft.provider === 'gemini' ? 'Gemini' : 'Groq';
      showSettingsFeedback(
        result.usedServerKey
          ? `${label} server .env key connection successful. Settings saved.`
          : `${label} connection successful. Settings saved.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection failed.';
      showSettingsFeedback(msg, true);
    } finally {
      els.settingsAiTestBtn.disabled = false;
      els.settingsAiTestBtn.textContent = 'Test Connection';
    }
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
      state.subtitleLang = refreshed.subtitleLang;
      state.watchSubLang = refreshed.subtitleLang;
      state.ai = refreshed.ai;
      els.settingsServerSelect.value = state.preferredServer;
      els.subLangSelect.value = state.watchSubLang;
      applyShowRatings();
      applySubtitleAndAiSettingsUI();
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
    state.subtitleLang = 'en';
    state.watchSubLang = 'en';
    state.ai = { ...DEFAULT_AI_SETTINGS };
    state.subOffsetSec = 0;
    els.settingsServerSelect.value = state.preferredServer;
    els.subLangSelect.value = 'en';
    els.apikeyInput.value = '';
    applyShowRatings();
    applySubtitleAndAiSettingsUI();
    syncSubtitleControlsUI();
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
      state.watchHistoryDurationSec = 0;
      syncActiveEpisodeTmdbDuration();
      syncWatchHeaderAndUrl(false);
      resetWatchSubtitles(true);
      renderEpisodeGrid();
      updateEpisodeNavButtons();
      if (state.watchImdbId) loadOnlineSubtitlesForWatch(true);
    }

    if (typeof d.duration === 'number' && Number.isFinite(d.duration) && d.duration > 60) {
      const prevDur = state.playerDurationSec;
      state.playerDurationSec = Number(d.duration);
      if (
        (!state.subAutoRefinedForDuration || Math.abs(state.playerDurationSec - prevDur) > 30) &&
        state.onlineSubTracks.length > 0
      ) {
        state.subAutoRefinedForDuration = true;
        const ranked = rankSubtitleTracks(state.onlineSubTracks, getSubtitleRankingContext());
        state.onlineSubTracks = ranked;
        populateSubTrackSelect(ranked, state.localSubLabel);
        if (
          !state.subUserManuallySelected &&
          !state.subTranslating &&
          state.activeSubTrackId !== 'local' &&
          state.activeSubTrackId !== ''
        ) {
          const best = pickBestSubtitleTrack(ranked, state.watchSubLang);
          if (best && best.id !== state.activeSubTrackId) {
            void selectOnlineTrack(best, true, true);
          }
        }
      }
    }

    if (typeof d.currentTime === 'number' && Number.isFinite(d.currentTime) && d.currentTime >= 0) {
      state.playerTimeSec = Number(d.currentTime);
      state.playerTimePerf = performance.now();
      state.playerHasTimeSignal = true;
      if (d.event === 'play' || d.event === 'timeupdate') {
        state.playerPlaying = true;
      } else if (d.event === 'pause' || d.event === 'ended') {
        state.playerPlaying = false;
      }
      refreshActiveSubtitleCue();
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
      if (els.watchStage.classList.contains('is-fs-fallback')) {
        e.preventDefault();
        exitFallbackFullscreen();
        return;
      }
      if (getFullscreenElement()) return;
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
    } else if (e.key === 'c' || e.key === 'C') {
      if (!els.watchView.hidden && state.subCues.length > 0) {
        e.preventDefault();
        state.subVisible = !state.subVisible;
        syncSubtitleControlsUI();
        refreshActiveSubtitleCue();
      }
    } else if (e.key === 'f' || e.key === 'F') {
      if (!els.watchView.hidden) {
        e.preventDefault();
        toggleStageFullscreen();
      }
    } else if (e.key === '[') {
      if (!els.watchView.hidden && state.subCues.length > 0) {
        e.preventDefault();
        adjustSubOffset(-0.25);
      }
    } else if (e.key === ']') {
      if (!els.watchView.hidden && state.subCues.length > 0) {
        e.preventDefault();
        adjustSubOffset(0.25);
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
applySubtitleAndAiSettingsUI();
syncServerAiStatusUI();
syncSubtitleControlsUI();
syncPaneTabs();
bindEvents();
syncWatchlistAndHistoryUI();
loadSpotlight();
loadTopChart('all');
void loadServerAiStatus().finally(() => {
  applyUrlRoute();
});
