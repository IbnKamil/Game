export interface ModelSettings {
  apiKey: string;
  model: string;
  baseUrl: string;
}

const SETTINGS_KEY = 'distrikt.modelSettings.v1';

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  apiKey: '',
  model: 'deepseek-chat',
  baseUrl: 'https://api.deepseek.com',
};

export const MODEL_PRESETS = [
  'deepseek-chat',
  'deepseek-reasoner',
  'gpt-4o',
  'gpt-4.1',
  'gpt-4.1-mini',
  'o4-mini',
  'gpt-4o-mini',
] as const;

export const PROVIDER_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
] as const;

export function loadModelSettings(): ModelSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_MODEL_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<ModelSettings>;
    return {
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: sanitizeModel(parsed.model) || DEFAULT_MODEL_SETTINGS.model,
      baseUrl: sanitizeBaseUrl(parsed.baseUrl) || DEFAULT_MODEL_SETTINGS.baseUrl,
    };
  } catch {
    return { ...DEFAULT_MODEL_SETTINGS };
  }
}

export function saveModelSettings(next: ModelSettings): void {
  const clean: ModelSettings = {
    apiKey: next.apiKey.trim(),
    model: sanitizeModel(next.model) || DEFAULT_MODEL_SETTINGS.model,
    baseUrl: sanitizeBaseUrl(next.baseUrl) || DEFAULT_MODEL_SETTINGS.baseUrl,
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(clean));
}

export function hasModelCredentials(settings = loadModelSettings()): boolean {
  return settings.apiKey.length > 0 && settings.model.length > 0;
}

function sanitizeModel(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, 80);
}

function sanitizeBaseUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^\s]+$/i.test(trimmed)) return '';
  return trimmed.slice(0, 200);
}
