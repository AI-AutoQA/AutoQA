export const CAPABILITY_REGISTRY = {
  'common.openExternalLink': {
    description: 'Validate and open an external link without asserting third-party page content.',
    requiredFields: [],
    optionalFields: ['expectedDomain', 'urlContains', 'selector'],
    targetRecommended: true,
  },
  'common.submitSearch': {
    description: 'Submit a site search through a search input using fill + Enter.',
    requiredFields: ['query'],
    optionalFields: ['selector', 'expectedUrlContains'],
    targetRecommended: true,
  },
  'helpDocument.open': {
    description: 'Open a help document that may appear as a popup, PDF request, or download.',
    requiredFields: [],
    optionalFields: ['name', 'selector', 'expectedUrlContains'],
    targetRecommended: true,
  },
  'institution.selectRelatedSite': {
    description: 'Select a related institution option using stable aliases or real option values.',
    requiredFields: ['value'],
    optionalFields: ['selector'],
    targetRecommended: true,
  },
};

export function listCapabilities() {
  return Object.keys(CAPABILITY_REGISTRY);
}

export function getCapabilityDefinition(capability) {
  return CAPABILITY_REGISTRY[capability] ?? null;
}

export function resolveHelpDocumentSelector(name) {
  const key = normalizeToken(name);
  const selectors = {
    browsercertificate: '#browserCerInfo',
    browsercertificateguide: '#browserCerInfo',
    browsercert: '#browserCerInfo',
    anysign: '#anySignInfo',
    anysignguide: '#anySignInfo',
  };
  return selectors[key] ?? null;
}

function normalizeToken(value) {
  return String(value ?? '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}