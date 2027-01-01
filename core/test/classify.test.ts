import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserOf, channelOf, deviceOf, isBot, mediumOf, sourceOf } from '../server/classify.ts';
import { UA } from './helpers.ts';

test('channel classification follows GA4 default groups plus AI answers', () => {
  const cases: Array<[Record<string, string>, string, string]> = [
    [{}, 'Direct', 'Direct'],
    [{ referrer_host: 'chatgpt.com' }, 'AI answers', 'ChatGPT'],
    [{ utm_source: 'chatgpt.com' }, 'AI answers', 'ChatGPT'],
    [{ referrer_host: 'chat.openai.com' }, 'AI answers', 'ChatGPT'],
    [{ referrer_host: 'perplexity.ai' }, 'AI answers', 'Perplexity'],
    [{ referrer_host: 'claude.ai' }, 'AI answers', 'Claude'],
    [{ referrer_host: 'gemini.google.com' }, 'AI answers', 'Gemini'],
    [{ referrer_host: 'copilot.microsoft.com' }, 'AI answers', 'Copilot'],
    [{ referrer_host: 'google.com' }, 'Organic Search', 'Google organic'],
    [{ referrer_host: 'google.co.uk' }, 'Organic Search', 'Google organic'],
    [{ referrer_host: 'bing.com' }, 'Organic Search', 'Bing'],
    [{ referrer_host: 'duckduckgo.com' }, 'Organic Search', 'DuckDuckGo'],
    [{ utm_source: 'google', utm_medium: 'cpc' }, 'Paid Search', 'Google Ads'],
    [{ referrer_host: 'google.com', utm_source: 'google', utm_medium: 'ppc' }, 'Paid Search', 'Google Ads'],
    [{ referrer_host: 'google.com', utm_source: 'google', utm_medium: 'cpc', utm_campaign: '12345' }, 'Paid Search', 'Google Ads'],
    [{ utm_source: 'bing', utm_medium: 'cpc' }, 'Paid Search', 'Microsoft Ads'],
    [{ referrer_host: 'bing.com', utm_source: 'bing', utm_medium: 'cpc' }, 'Paid Search', 'Microsoft Ads'],
    [{ utm_source: 'facebook', utm_medium: 'paid_social' }, 'Paid Social', 'Facebook ads'],
    [{ referrer_host: 'facebook.com' }, 'Organic Social', 'Facebook'],
    [{ referrer_host: 'l.instagram.com' }, 'Organic Social', 'Instagram'],
    [{ referrer_host: 't.co' }, 'Organic Social', 'X'],
    [{ referrer_host: 'youtube.com' }, 'Organic Video', 'YouTube'],
    [{ utm_source: 'newsletter', utm_medium: 'email' }, 'Email', 'newsletter'],
    [{ referrer_host: 'mail.google.com' }, 'Email', 'mail.google.com'],
    [{ utm_source: 'partner', utm_medium: 'display' }, 'Display', 'partner'],
    [{ referrer_host: 'partner.sample.test' }, 'Referral', 'partner.sample.test'],
    [{ utm_source: 'flyer' }, 'Unassigned', 'flyer']
  ];
  for (const [f, channel, source] of cases) {
    const c = channelOf(f);
    assert.equal(c, channel, `channel for ${JSON.stringify(f)}`);
    assert.equal(sourceOf(c, f), source, `source for ${JSON.stringify(f)}`);
  }
  assert.equal(mediumOf('Direct', {}), '(none)');
  assert.equal(mediumOf('Organic Search', { referrer_host: 'google.com' }), 'organic');
  assert.equal(mediumOf('AI answers', { referrer_host: 'chatgpt.com' }), 'referral');
  assert.equal(mediumOf('Paid Search', { utm_medium: 'cpc' }), 'cpc');
});

test('user agent parse gives device and browser', () => {
  assert.deepEqual([deviceOf(UA.iphone), browserOf(UA.iphone)], ['Phone', 'Safari']);
  assert.deepEqual([deviceOf(UA.android), browserOf(UA.android)], ['Phone', 'Chrome']);
  assert.deepEqual([deviceOf(UA.ipad), browserOf(UA.ipad)], ['Tablet', 'Safari']);
  assert.deepEqual([deviceOf(UA.mac), browserOf(UA.mac)], ['Desktop', 'Safari']);
  assert.deepEqual([deviceOf(UA.win), browserOf(UA.win)], ['Desktop', 'Chrome']);
  assert.deepEqual([deviceOf(UA.edge), browserOf(UA.edge)], ['Desktop', 'Edge']);
  assert.equal(browserOf('Mozilla/5.0 (Windows NT 10.0; rv:131.0) Gecko/20100101 Firefox/131.0'), 'Firefox');
});

test('bot filter catches crawlers and spares real browsers', () => {
  for (const ua of Object.values(UA).filter(u => u !== UA.gptbot && u !== UA.headless)) assert.equal(isBot(ua), false, ua);
  for (const ua of [UA.gptbot, UA.headless, 'Googlebot/2.1 (+http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; OAI-SearchBot/1.0)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)', 'python-requests/2.32.3', '']) {
    assert.equal(isBot(ua), true, ua);
  }
});
