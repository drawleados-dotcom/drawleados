import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import BNICampaignsTab from './BNICampaignsTab';
import api from '../../utils/api';

jest.mock('../../utils/api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() }, API_BASE: 'https://example.com/api' }));
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

const template = { template_id: 'tpl_1', name: 'boss_consultation', status: 'APPROVED', language: 'en', supported: true,
  body: 'Hi {{1}}, grow {{2}} with us.', variable_map: ['name', 'brand_name'], variable_count: 2,
  image_url: 'https://example.com/header.png', header: { format: 'IMAGE' },
  buttons: [{ type: 'URL', text: 'Book a free consultation', url: 'https://example.com/book' }] };
const leads = [
  { lead_id: 'boss_1', name: 'Ravi', phone: '+919876543210', industry_name: 'Kumar', category: 'Construction', preview_link: 'https://example.com/demo' },
  { lead_id: 'boss_2', name: 'Priya', phone: '+919876543211', industry_name: 'Solar', category: 'Energy' },
  { lead_id: 'boss_3', name: 'Opted out', phone: '+919876543212', wa_opt_out: true },
];
let container, root;
const click = async (element) => { expect(element).toBeTruthy(); await act(async () => element.click()); };
const button = (label) => [...document.querySelectorAll('button')].find((el) => el.textContent === label);
const change = async (element, value) => {
  await act(async () => {
    const proto = element.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeEach(async () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  window.confirm = jest.fn(() => true);
  api.get.mockImplementation(async (url) => ({ data:
    url.endsWith('/settings') ? { configured: true, daily_send_cap: 250 } :
    url.endsWith('/templates') ? [template] : url.endsWith('/leads') ? leads :
    url.endsWith('/categories') ? ['Construction', 'Energy'] : url.endsWith('/summary') ? { summary: {}, by_category: [] } : [] }));
  api.post.mockImplementation(async (url, body) => ({ data: url.endsWith('/preview') ? {
    eligible: body.include_outreach_ids.length, skipped: {}, by_category: [], members: [{ name: 'Ravi', brand_name: 'Kumar' }],
  } : { recipient_count: 1 } }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<BNICampaignsTab categories={[]} bgCard="bg-black" bgSecondary="bg-gray-900" textPrimary="text-white" textSecondary="text-gray-400" borderColor="border-gray-700" />));
  await click(document.querySelector('[data-testid="bni-campaigns-sub-boss2026"]'));
  await act(async () => jest.advanceTimersByTime(350));
});

afterEach(async () => { await act(async () => root.unmount()); container.remove(); jest.useRealTimers(); });

test('selected send keeps exact lead IDs through preview and campaign creation', async () => {
  await change(document.querySelector('[aria-label="Template for lead previews"]'), 'tpl_1');
  await click(document.querySelector('[aria-label="Select Ravi"]'));
  expect(document.querySelector('[aria-label="Select Opted out"]').disabled).toBe(true);
  await click(document.querySelector('[data-testid="bni-boss2026-send-selected"]'));
  await change(document.querySelector('[data-testid="bni-campaign-name"]'), 'Selected consultation');
  await click(document.querySelector('[data-testid="bni-campaign-preview"]'));
  expect(api.post).toHaveBeenCalledWith('/bni/campaigns/audience/preview', expect.objectContaining({ source: 'boss2026', include_outreach_ids: ['boss_1'] }));
  await click(document.querySelector('[data-testid="bni-campaign-send-now"]'));
  expect(api.post).toHaveBeenCalledWith('/bni/campaigns', expect.objectContaining({ template_id: 'tpl_1', send_now: true, audience: expect.objectContaining({ include_outreach_ids: ['boss_1'] }) }));
});

test('bulk send excludes opted-out leads and previews every shown eligible lead', async () => {
  await click(document.querySelector('[data-testid="bni-boss2026-new-campaign"]'));
  await click(document.querySelector('[data-testid="bni-campaign-preview"]'));
  expect(api.post).toHaveBeenCalledWith('/bni/campaigns/audience/preview', expect.objectContaining({ include_outreach_ids: ['boss_1', 'boss_2'] }));
});

test('template tab opens editor with image upload and consultation URL', async () => {
  await click(button('WhatsApp templates'));
  expect(document.querySelector('a[href="https://example.com/book"]')).toBeTruthy();
  await click(button('New template'));
  expect(document.querySelector('input[type="file"]').accept).toBe('image/jpeg,image/png');
  expect(document.querySelector('input[type="url"]')).toBeTruthy();
  expect(document.body.textContent).toContain('{{industry_name}}');
});

test('lead message preview personalizes name and industry and includes image and booking link', async () => {
  await change(document.querySelector('[aria-label="Template for lead previews"]'), 'tpl_1');
  await click(document.querySelector('[data-testid="bni-boss2026-row-boss_1"] button'));
  expect(document.body.textContent).toContain('Hi Ravi, grow Kumar with us.');
  expect(document.querySelector('img[src="https://example.com/header.png"]')).toBeTruthy();
  expect(document.querySelector('a[href="https://example.com/book"]')).toBeTruthy();
});
