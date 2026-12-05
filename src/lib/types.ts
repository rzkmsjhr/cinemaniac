export type MediaType = 'movie' | 'tv' | 'person';

export interface MediaItem {
  id: number;
  mediaType: MediaType;
  title: string;
  year: string;
  releaseDate: string;
  rating: string;
  voteAverage: number;
  popularity: number;
  overview: string;
  posterPath: string;
  backdropPath: string;
  genreIds: number[];
  department?: string;
}

export interface HistoryEntry {
  id: number;
  mediaType: 'movie' | 'tv';
  title: string;
  year: string;
  rating: string;
  overview: string;
  posterPath: string;
  backdropPath: string;
  genreIds: number[];
  season: number;
  episode: number;
  server: string;
  currentTime: number;
  duration: number;
  updatedAt: number;
}

export interface ServerConfig {
  key: string;
  label: string;
  movie: (id: number) => string;
  tv: (id: number, season: number, episode: number) => string;
  startAt?: (url: string, seconds: number) => string;
  resumesItself?: boolean;
  reportsProgress?: boolean;
}

export interface AppSettings {
  preferredServer: string;
  showRatings: boolean;
  subtitleLang: SubtitleLang;
  ai: AiTranslationSettings;
}

export type SubtitleLang = 'en' | 'id';
export type AiProvider = 'groq' | 'gemini';

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface OnlineSubtitleTrack {
  id: string;
  lang: string;
  langCode: SubtitleLang | 'other';
  label: string;
  rawName: string;
  url: string;
  fpsMilli?: number;
  durationSec?: number;
  cueCount?: number;
}

export interface AiTranslationSettings {
  provider: AiProvider;
  groqApiKey: string;
  groqModel: string;
  geminiApiKey: string;
  geminiModel: string;
  fallbackEnabled: boolean;
  autoTranslate: boolean;
}

export interface SearchFilters {
  type: 'all' | 'movie' | 'tv' | 'person';
  genre: string;
  year: string;
  sort: 'relevance' | 'popularity' | 'rating' | 'newest';
}

export interface SeasonSummary {
  season_number: number;
  name: string;
  episode_count: number;
}

export interface EpisodeItem {
  episode_number: number;
  season_number: number;
  name: string;
  overview: string;
  still_path: string | null;
  air_date: string | null;
  runtime: number | null;
}

export interface CastMember {
  id: number;
  name: string;
  character: string;
  profile_path: string | null;
}

export interface VideoEntry {
  site: string;
  type: string;
  key: string;
  name: string;
}

export interface TitleDetailsResponse {
  id: number;
  title?: string;
  name?: string;
  overview?: string;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  popularity?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  runtime?: number | null;
  number_of_seasons?: number | null;
  status?: string;
  genres?: Array<{ id: number; name: string }>;
  networks?: Array<{ id: number; name: string }>;
  seasons?: SeasonSummary[];
  credits?: {
    cast?: CastMember[];
  };
  videos?: {
    results?: VideoEntry[];
  };
  recommendations?: {
    results?: Array<Record<string, unknown>>;
  };
  imdb_id?: string | null;
  external_ids?: {
    imdb_id?: string | null;
  };
}

export interface NetworkStudioItem {
  id: number;
  name: string;
  kind: 'network' | 'studio';
  logo: string;
}

export interface CollectionSummary {
  id: number;
  name: string;
  backdrop: string;
  count: number;
}
