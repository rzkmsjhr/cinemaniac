import type { ServerConfig } from './types';

export const TMDB_BASE = 'https://api.themoviedb.org/3';
export const TMDB_IMG = 'https://image.tmdb.org/t/p';
export const DEFAULT_TMDB_KEY = '4803cc94c4172a32fc2851dda48d254f';

export const SERVERS: ServerConfig[] = [
  {
    key: 'vidfast',
    label: 'VidFast',
    movie: (id) => `https://vidfast.vc/movie/${id}?autoPlay=true`,
    tv: (id, s, e) => `https://vidfast.vc/tv/${id}/${s}/${e}?autoPlay=true`,
    startAt: (url, t) => `${url}&startAt=${Math.floor(t)}`,
    reportsProgress: true,
  },
  {
    key: 'vidlink',
    label: 'VidLink',
    movie: (id) => `https://vidlink.pro/movie/${id}?autoplay=true&primaryColor=0e7d96`,
    tv: (id, s, e) => `https://vidlink.pro/tv/${id}/${s}/${e}?autoplay=true&primaryColor=0e7d96`,
    resumesItself: true,
    reportsProgress: true,
  },
  {
    key: 'xpass',
    label: 'Xpass',
    movie: (id) => `https://play.xpass.top/e/movie/${id}`,
    tv: (id, s, e) => `https://play.xpass.top/e/tv/${id}/${s}/${e}`,
  },
  {
    key: 'vidrock',
    label: 'VidRock',
    movie: (id) => `https://vidrock.net/embed/movie/${id}?autoplay=true`,
    tv: (id, s, e) =>
      `https://vidrock.net/embed/tv/${id}/${s}/${e}?autoplay=true&nextbutton=false&episodeselector=false`,
  },
  {
    key: 'vidnest',
    label: 'VidNest',
    movie: (id) => `https://vidnest.fun/movie/${id}`,
    tv: (id, s, e) => `https://vidnest.fun/tv/${id}/${s}/${e}`,
  },
  {
    key: 'primesrc',
    label: 'PrimeSrc',
    movie: (id) => `https://primesrc.me/embed/movie?tmdb=${id}`,
    tv: (id, s, e) => `https://primesrc.me/embed/tv?tmdb=${id}&season=${s}&episode=${e}`,
  },
];

export const PROGRESS_ORIGINS = ['https://vidfast.vc', 'https://vidlink.pro'];

export const SUBTITLE_LANGUAGES: Array<{
  code: 'en' | 'id';
  label: string;
  compactLabel: string;
  shortLabel: string;
  iso3: string;
  aiName: string;
}> = [
  {
    code: 'en',
    label: 'English',
    compactLabel: 'English',
    shortLabel: 'EN',
    iso3: 'eng',
    aiName: 'English',
  },
  {
    code: 'id',
    label: 'Indonesian (Bahasa Indonesia)',
    compactLabel: 'Indonesian',
    shortLabel: 'ID',
    iso3: 'ind',
    aiName: 'Indonesian (Bahasa Indonesia)',
  },
];

export const GROQ_MODELS = [
  { id: 'qwen/qwen3.8-27b', label: 'qwen/qwen3.8-27b (Ultra Fast - Recommended)' },
  { id: 'openai/gpt-oss-120b', label: 'openai/gpt-oss-120b (High Capability 120B)' },
  { id: 'openai/gpt-oss-20b', label: 'openai/gpt-oss-20b (Compact 20B)' },
  { id: 'llama-3.3-70b-versatile', label: 'llama-3.3-70b-versatile (Llama 3.3 70B)' },
];

export const GEMINI_MODELS = [
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (Ultra Fast - Recommended)' },
  { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite (Fast Lite)' },
  { id: 'gemini-flash-lite-latest', label: 'gemini-flash-lite-latest (Latest Lite Alias)' },
  { id: 'gemini-3-flash-preview', label: 'gemini-3-flash-preview (Minimal-Thinking Preview)' },
  { id: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite (Stable 2.5 Lite)' },
];

export const DEFAULT_AI_SETTINGS = {
  provider: 'groq' as const,
  groqApiKey: '',
  groqModel: 'qwen/qwen3.8-27b',
  geminiApiKey: '',
  geminiModel: 'gemini-3.1-flash-lite',
  fallbackEnabled: true,
  autoTranslate: true,
};

export const FEED_TITLES: Record<string, string> = {
  continue: 'Continue Watching',
  trending: 'Trending This Week',
  now_playing: 'Now Playing',
  top_rated: 'Top Rated Films',
  tv_popular: 'TV Series',
  networks: 'Networks & Studios',
  collections: 'Film Collections',
  watchlist: 'Watchlist',
};

export const GENRE_NAMES: Record<number, string> = {
  12: 'Adventure',
  14: 'Fantasy',
  16: 'Animation',
  18: 'Drama',
  27: 'Horror',
  28: 'Action',
  35: 'Comedy',
  36: 'History',
  37: 'Western',
  53: 'Thriller',
  80: 'Crime',
  99: 'Documentary',
  878: 'Sci-Fi',
  9648: 'Mystery',
  10402: 'Music',
  10749: 'Romance',
  10751: 'Family',
  10752: 'War',
  10759: 'Action & Adventure',
  10762: 'Kids',
  10763: 'News',
  10764: 'Reality',
  10765: 'Sci-Fi & Fantasy',
  10766: 'Soap',
  10767: 'Talk',
  10768: 'War & Politics',
};

export const TV_GENRE_MAP: Record<string, string> = {
  '28': '10759',
  '12': '10759',
  '878': '10765',
  '14': '10765',
};

export interface SurpriseGenre {
  name: string;
  movie: number | null;
  tv: number | null;
}

export const SURPRISE_GENRES: SurpriseGenre[] = [
  { name: 'Action', movie: 28, tv: 10759 },
  { name: 'Adventure', movie: 12, tv: 10759 },
  { name: 'Animation', movie: 16, tv: 16 },
  { name: 'Comedy', movie: 35, tv: 35 },
  { name: 'Crime', movie: 80, tv: 80 },
  { name: 'Documentary', movie: 99, tv: 99 },
  { name: 'Drama', movie: 18, tv: 18 },
  { name: 'Fantasy', movie: 14, tv: 10765 },
  { name: 'Horror', movie: 27, tv: null },
  { name: 'Mystery', movie: 9648, tv: 9648 },
  { name: 'Romance', movie: 10749, tv: null },
  { name: 'Sci-Fi', movie: 878, tv: 10765 },
  { name: 'Thriller', movie: 53, tv: null },
];

export const HOME_NETWORKS = [
  { id: 213, name: 'Netflix' },
  { id: 2739, name: 'Disney+' },
  { id: 1024, name: 'Prime Video' },
  { id: 3186, name: 'HBO Max', logo: '/xbYyhmzn6oq3RoV6MT03ZUMMo7L.png' },
  { id: 2552, name: 'Apple TV+' },
  { id: 453, name: 'Hulu' },
  { id: 1112, name: 'Crunchyroll', logo: '/dOMUSdqs9aD6buzolSllaUMcQJy.png' },
  { id: 4330, name: 'Paramount+', logo: '/16OxSHMEIM8grzWahocwOH1ZOtw.png' },
];

export const HOME_STUDIOS = [
  { id: 420, name: 'Marvel Studios' },
  { id: 3, name: 'Pixar' },
  { id: 2, name: 'Walt Disney Pictures' },
  { id: 174, name: 'Warner Bros. Pictures' },
  { id: 33, name: 'Universal Pictures' },
  { id: 521, name: 'DreamWorks Animation' },
  { id: 4, name: 'Paramount Pictures' },
  { id: 5, name: 'Columbia Pictures' },
  { id: 25, name: '20th Century Fox' },
  { id: 923, name: 'Legendary Pictures' },
];

export const HOME_COLLECTIONS = [
  10, 1241, 119, 86311, 9485, 328, 87359, 404609, 528, 10194, 263, 645,
];

export const POSTER_FALLBACK =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 342 513'%3E%3Crect width='342' height='513' fill='%232c3540'/%3E%3Ctext x='50%25' y='50%25' fill='%23d5dce4' font-family='sans-serif' font-size='20' font-weight='700' text-anchor='middle'%3ENO POSTER%3C/text%3E%3C/svg%3E";

export const BACKDROP_FALLBACK =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1280 720'%3E%3Crect width='1280' height='720' fill='%232c3540'/%3E%3C/svg%3E";

export const STILL_FALLBACK =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 320 180'%3E%3Crect width='320' height='180' fill='%232c3540'/%3E%3Ctext x='50%25' y='52%25' fill='%23d5dce4' font-family='sans-serif' font-size='14' font-weight='700' text-anchor='middle'%3EEPISODE%3C/text%3E%3C/svg%3E";
