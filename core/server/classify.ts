// Pure rules with no I/O: bot filter, user agent parse, channel groups and source names.

// Known bots: search and AI crawlers, link previewers, monitors, headless browsers and HTTP libraries.
const BOT = new RegExp([
  'bot\\b', 'bot/', 'crawl', 'spider', 'slurp', 'scrape', 'archiver', 'fetcher',
  'gptbot', 'chatgpt-user', 'oai-searchbot', 'claudebot', 'claude-user', 'claude-searchbot', 'claude-web', 'anthropic-ai',
  'perplexitybot', 'perplexity-user', 'ccbot', 'bytespider', 'amazonbot', 'applebot', 'google-extended', 'googleother',
  'google-inspectiontool', 'cohere-ai', 'diffbot', 'youbot', 'meta-externalagent', 'meta-externalfetcher', 'facebookexternalhit',
  'facebookcatalog', 'imagesiftbot', 'timpibot', 'omgili', 'petalbot', 'semrush', 'ahrefs', 'mj12', 'dotbot', 'dataforseo',
  'headlesschrome', 'headless', 'phantomjs', 'puppeteer', 'playwright', 'selenium', 'webdriver', 'electron/',
  'lighthouse', 'chrome-lighthouse', 'pagespeed', 'gtmetrix', 'pingdom', 'uptime', 'statuscake', 'site24x7', 'newrelic',
  'curl/', 'wget', 'python-requests', 'python-urllib', 'aiohttp', 'httpx', 'go-http-client', 'java/', 'okhttp', 'axios',
  'node-fetch', 'undici', 'libwww', 'httpclient', 'postman', 'insomnia', 'embedly', 'quora link preview', 'slackbot',
  'discordbot', 'telegrambot', 'whatsapp', 'skypeuripreview', 'vercel-screenshot', 'vercelbot'
].join('|'), 'i');

export function isBot(ua: string | null | undefined): boolean {
  if (!ua || ua.length < 20) return true;
  return BOT.test(ua);
}

export function deviceOf(ua: string): 'Phone' | 'Tablet' | 'Desktop' {
  if (/ipad|tablet|kindle|silk|playbook|(android(?!.*mobile))/i.test(ua)) return 'Tablet';
  if (/mobi|iphone|ipod|android|windows phone|blackberry|opera mini/i.test(ua)) return 'Phone';
  return 'Desktop';
}

export function browserOf(ua: string): string {
  if (/edg(e|a|ios)?\//i.test(ua)) return 'Edge';
  if (/samsungbrowser/i.test(ua)) return 'Samsung Internet';
  if (/opr\/|opera/i.test(ua)) return 'Opera';
  if (/firefox|fxios/i.test(ua)) return 'Firefox';
  if (/fban|fbav|instagram|linkedinapp|snapchat|tiktok/i.test(ua)) return 'Other';
  if (/chrome|crios|chromium/i.test(ua)) return 'Chrome';
  if (/safari/i.test(ua) && /version\//i.test(ua)) return 'Safari';
  if (/iphone|ipad|ipod/i.test(ua)) return 'Safari';
  return 'Other';
}

// AI answer platforms: referring host (or utm_source) to platform name.
export const AI_PLATFORMS: Array<[string, RegExp]> = [
  ['ChatGPT', /^(chatgpt\.com|chat\.openai\.com)$/],
  ['Perplexity', /^(perplexity\.ai)$/],
  ['Claude', /^(claude\.ai)$/],
  ['Gemini', /^(gemini\.google\.com|bard\.google\.com)$/],
  ['Copilot', /^(copilot\.microsoft\.com)$/]
];
export const AI_NAMES = AI_PLATFORMS.map(p => p[0]);

const SEARCH: Array<[string, RegExp]> = [
  ['Google', /(^|\.)google\.[a-z.]+$/],
  ['Bing', /(^|\.)bing\.com$/],
  ['Yahoo', /(^|\.)yahoo\.[a-z.]+$/],
  ['DuckDuckGo', /(^|\.)duckduckgo\.com$/],
  ['Ecosia', /(^|\.)ecosia\.org$/],
  ['Brave', /^search\.brave\.com$/],
  ['Baidu', /(^|\.)baidu\.com$/],
  ['Yandex', /(^|\.)yandex\.[a-z.]+$/],
  ['Ask', /(^|\.)ask\.com$/],
  ['AOL', /(^|\.)aol\.com$/]
];
const SEARCH_SOURCES = /^(google|bing|yahoo|duckduckgo|ecosia|brave|baidu|yandex|ask|aol)$/;
const SOCIAL: Array<[string, RegExp]> = [
  ['Facebook', /(^|\.)(facebook\.com|fb\.com|fb\.me)$/],
  ['Instagram', /(^|\.)instagram\.com$/],
  ['LinkedIn', /(^|\.)(linkedin\.com|lnkd\.in)$/],
  ['X', /^(t\.co|twitter\.com|x\.com|mobile\.twitter\.com)$/],
  ['Pinterest', /(^|\.)pinterest\.[a-z.]+$/],
  ['Reddit', /(^|\.)reddit\.com$/],
  ['TikTok', /(^|\.)tiktok\.com$/],
  ['Threads', /(^|\.)threads\.(net|com)$/],
  ['Nextdoor', /(^|\.)nextdoor\.com$/]
];
const SOCIAL_SOURCES = /^(facebook|fb|instagram|ig|linkedin|twitter|x|pinterest|reddit|tiktok|threads|nextdoor|meta)$/;
const SOCIAL_NAMES: Record<string, string> = {
  facebook: 'Facebook', fb: 'Facebook', meta: 'Facebook', instagram: 'Instagram', ig: 'Instagram', linkedin: 'LinkedIn', twitter: 'X', x: 'X',
  pinterest: 'Pinterest', reddit: 'Reddit', tiktok: 'TikTok', threads: 'Threads', nextdoor: 'Nextdoor'
};
const VIDEO: Array<[string, RegExp]> = [['YouTube', /(^|\.)(youtube\.com|youtu\.be)$/], ['Vimeo', /(^|\.)vimeo\.com$/]];
const WEBMAIL = /^(mail\.google\.com|outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com|mail\.yahoo\.com)$/;

const find = (list: Array<[string, RegExp]>, host: string): string | null => {
  for (const [name, re] of list) if (re.test(host)) return name;
  return null;
};

export interface SourceFields {
  referrer_host?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
}

export function aiPlatform(f: SourceFields): string | null {
  const host = (f.referrer_host || '').toLowerCase();
  const src = (f.utm_source || '').toLowerCase().replace(/^www\./, '');
  return find(AI_PLATFORMS, host) || find(AI_PLATFORMS, src);
}

/** GA4's default channel groups, plus "AI answers" checked first. */
export function channelOf(f: SourceFields): string {
  const host = (f.referrer_host || '').toLowerCase();
  const src = (f.utm_source || '').toLowerCase();
  const med = (f.utm_medium || '').toLowerCase();
  const camp = (f.utm_campaign || '').toLowerCase();
  if (aiPlatform(f)) return 'AI answers';
  if (!host && !src && (!med || med === '(none)' || med === '(not set)')) return 'Direct';
  if (src === '(direct)' && (!med || med === '(none)' || med === '(not set)')) return 'Direct';
  const isSearch = !!find(SEARCH, host) || SEARCH_SOURCES.test(src) || !!find(SEARCH, src);
  const isSocial = !!find(SOCIAL, host) || SOCIAL_SOURCES.test(src) || !!find(SOCIAL, src);
  const isVideo = !!find(VIDEO, host) || /^(youtube|vimeo)$/.test(src);
  if (camp.includes('cross-network')) return 'Cross-network';
  const paid = /^(.*cp.*|ppc|retargeting|paid.*)$/.test(med);
  if (paid && /shop|shopping/.test(camp)) return 'Paid Shopping';
  if (paid && isSearch) return 'Paid Search';
  if (paid && isSocial) return 'Paid Social';
  if (paid && isVideo) return 'Paid Video';
  if (/^(display|banner|expandable|interstitial|cpm)$/.test(med)) return 'Display';
  if (paid) return 'Paid Other';
  if (/email|e-mail|e_mail|e mail|newsletter/.test(src + ' ' + med) || WEBMAIL.test(host)) return 'Email';
  if (isSocial || /^(social|social-network|social-media|sm|social network|social media)$/.test(med)) return 'Organic Social';
  if (isVideo || /video/.test(med)) return 'Organic Video';
  if (isSearch || med === 'organic') return 'Organic Search';
  if (med === 'affiliate') return 'Affiliates';
  if (/^(sms)$/.test(src) || med === 'sms') return 'SMS';
  if (/^(referral|app|link)$/.test(med) || host) return 'Referral';
  return 'Unassigned';
}

/** A short source name for the Sources table: "Google organic", "Google Ads", "ChatGPT", "Facebook", a host or a utm_source. */
export function sourceOf(channel: string, f: SourceFields): string {
  const host = (f.referrer_host || '').toLowerCase();
  const src = (f.utm_source || '').toLowerCase();
  if (channel === 'Direct') return 'Direct';
  if (channel === 'AI answers') return aiPlatform(f) || 'AI answers';
  const engine = find(SEARCH, host) || find(SEARCH, src) || (SEARCH_SOURCES.test(src) ? src.charAt(0).toUpperCase() + src.slice(1) : null);
  if (channel === 'Paid Search') return engine === 'Google' ? 'Google Ads' : engine === 'Bing' ? 'Microsoft Ads' : `${engine || src || host} ads`;
  if (channel === 'Organic Search') return engine === 'Google' ? 'Google organic' : engine || src || host || 'Organic search';
  const social = find(SOCIAL, host) || find(SOCIAL, src) || SOCIAL_NAMES[src] || null;
  if (social && (channel === 'Organic Social' || channel === 'Paid Social')) return channel === 'Paid Social' ? `${social} ads` : social;
  const video = find(VIDEO, host);
  if (video) return video;
  return f.utm_source || host || channel;
}

/** The medium column: utm_medium when tagged, else GA4's defaults. */
export function mediumOf(channel: string, f: SourceFields): string {
  if (f.utm_medium) return f.utm_medium;
  if (channel === 'Direct') return '(none)';
  if (channel === 'Organic Search') return 'organic';
  return 'referral';
}
