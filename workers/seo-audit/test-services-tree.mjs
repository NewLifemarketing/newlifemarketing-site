#!/usr/bin/env node
/**
 * Prove a site's own /services/ folder beats the model's guess.
 *
 *   node workers/seo-audit/test-services-tree.mjs
 *
 * On 2026-12-29 the live audit of newlifemarketing.ca named its services
 * "Demand Generation, Paid Ads, Google Ads, Ads". Eleven real services sit
 * under /services/, and the markup rules, with no model at all, read every
 * one of them. The page labeller's answer simply replaced the folder's. Its
 * answer also varies between runs, so this holds the rule with fixed inputs
 * rather than a live model call.
 */
import { preferServicesTree } from './worker.js';

const tree = (slug, name) => ({ slug, name, from: 'services tree', own: null });
const modelJunk = () => ({
  services: [
    { slug: 'demand-generation', name: 'Demand Generation', own: '/guides/demand-generation/' },
    { slug: 'paid-ads', name: 'Paid Ads', own: null },
    { slug: 'google-ads', name: 'Google Ads', own: '/services/google-ads/' },
    { slug: 'ads', name: 'Ads', own: null },
  ],
  areas: [{ slug: 'barrie', name: 'Barrie' }],
});
const pre = { services: [tree('seo', 'Seo'), tree('meta-ads', 'Meta Ads'), tree('google-ads', 'Google Ads'), tree('crm-buildout', 'Crm Buildout')] };
const menu = new Map([['seo', 'Search Engine Optimization'], ['crm-buildout', 'CRM Systems']]);
const names = (g) => g.services.map((s) => s.name).join(', ');

const CASES = [
  ['THE REGRESSION: the folder replaces the model\'s services', () => {
    const g = preferServicesTree(modelJunk(), pre, menu);
    return (g.services.length === 4 && !/Demand Generation|Paid Ads|^Ads$/.test(names(g))) || names(g);
  }],
  ['the site\'s own menu text names each service, not its slug', () => {
    const g = preferServicesTree(modelJunk(), pre, menu);
    return (/Search Engine Optimization/.test(names(g)) && /CRM Systems/.test(names(g)) && !/\bSeo\b|Crm Buildout/.test(names(g))) || names(g);
  }],
  ['where the model found the same page, its page match is kept', () => {
    const g = preferServicesTree(modelJunk(), pre, menu);
    const ga = g.services.find((s) => s.slug === 'google-ads');
    return (ga && ga.own === '/services/google-ads/') || JSON.stringify(ga);
  }],
  ['what the model said is kept beside the answer, not thrown away', () => {
    const g = preferServicesTree(modelJunk(), pre, menu);
    return (Array.isArray(g.services_from_model) && g.services_from_model.includes('Demand Generation')) || JSON.stringify(g.services_from_model);
  }],
  ['areas are the model\'s job and are left alone', () => {
    const g = preferServicesTree(modelJunk(), pre, menu);
    return (g.areas.length === 1 && g.areas[0].name === 'Barrie') || JSON.stringify(g.areas);
  }],
  ['a site with no services folder keeps the model\'s answer', () => {
    const g = preferServicesTree(modelJunk(), { services: [{ slug: 'x', name: 'X', from: 'nav' }] }, menu);
    return (names(g) === 'Demand Generation, Paid Ads, Google Ads, Ads' && !g.services_from_model) || names(g);
  }],
  ['one stray /services/ page is not a folder of services', () => {
    const g = preferServicesTree(modelJunk(), { services: [tree('seo', 'Seo')] }, menu);
    return names(g) === 'Demand Generation, Paid Ads, Google Ads, Ads' || names(g);
  }],
];

let pass = 0;
for (const [name, fn] of CASES) {
  let r; try { r = fn(); } catch (e) { r = 'threw: ' + e.message; }
  if (r === true) { pass++; console.log(`  pass  ${name}`); } else console.log(`  FAIL  ${name}\n        ${r}`);
}
console.log(`\n  ${pass}/${CASES.length} cases`);
if (pass !== CASES.length) { console.log('\nThe model can override a site\'s own services folder again.'); process.exitCode = 1; }
