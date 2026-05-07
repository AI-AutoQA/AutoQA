import { normalizePlaywrightError } from '../errors/normalizePlaywrightError.js';
import { ERROR_CODES }              from '../errors/errorCodes.js';

export async function executeSelectStep(_page, step, state, _elementMap, _policy, locator) {
  if (!locator) {
    const msg = 'Could not resolve element for "select" step';
    return { status: 'failed', errorCode: ERROR_CODES.TARGET_NOT_FOUND, error: msg, logs: [msg] };
  }
  const template = step.input?.valueTemplate ?? step.input?.value ?? '';
  const value    = state.interpolate(template);
  const timeout  = step.timeoutMs ?? 10000;
  const options  = await readOptions(locator, timeout);
  const resolved = resolveOption(options, value);
  const valueToSelect = resolved?.value ?? value;
  const attemptTimeout = Math.min(timeout, 3000);
  try {
    await locator.selectOption(valueToSelect, { timeout: attemptTimeout });
    if (resolved && resolved.value !== value) {
      return {
        status: 'retried_then_passed',
        logs: [`[partial] select option "${value}"를 실제 value "${resolved.value}" (${resolved.label})로 보정했습니다.`],
        extra: { selectedValue: resolved.value, requestedValue: value, selectedLabel: resolved.label },
      };
    }
    return { status: 'passed', logs: [], extra: { selectedValue: valueToSelect } };
  } catch (e) {
    const fallback = resolveOption(options.length > 0 ? options : await readOptions(locator, timeout), value);
    if (fallback && fallback.value !== value) {
      try {
        await locator.selectOption(fallback.value, { timeout: attemptTimeout });
        return {
          status: 'retried_then_passed',
          logs: [`[partial] select option "${value}"를 실제 value "${fallback.value}" (${fallback.label})로 보정했습니다.`],
          extra: { selectedValue: fallback.value, requestedValue: value, selectedLabel: fallback.label },
        };
      } catch { /* fall through to the original error */ }
    }
    if (options.length > 0) {
      return {
        status:    'failed',
        errorCode: ERROR_CODES.ASSERTION_FAILED,
        error:     `select option "${value}"를 찾지 못했습니다`,
        logs:      [`availableOptions=${options.map(option => `${option.label}:${option.value}`).join(' | ')}`],
      };
    }
    const { code, message } = normalizePlaywrightError(e);
    return { status: 'failed', errorCode: code, error: message, logs: [message] };
  }
}

async function readOptions(locator, timeout) {
  return locator.evaluate(select => Array.from(select.options ?? []).map(option => ({
    value: option.value,
    label: option.label || option.textContent || '',
    text:  option.textContent || '',
  })), undefined, { timeout: Math.min(timeout, 1000) }).catch(() => []);
}

function resolveOption(options, requested) {
  const needle = normalizeText(requested);
  if (!needle) return null;
  const aliases = buildSelectAliases(needle);

  return options.find(option => normalizeText(option.value) === needle)
    ?? options.find(option => normalizeText(option.label) === needle || normalizeText(option.text) === needle)
    ?? options.find(option => aliases.some(alias => normalizeText(option.label) === alias || normalizeText(option.text) === alias))
    ?? options.find(option => normalizeText(option.label).includes(needle) || normalizeText(option.text).includes(needle))
    ?? options.find(option => aliases.some(alias => normalizeText(option.label).includes(alias) || normalizeText(option.text).includes(alias)))
    ?? options.find(option => normalizeText(option.value).includes(needle))
    ?? null;
}

function buildSelectAliases(needle) {
  const aliases = {
    nps:   ['국민연금공단', '국민연금'],
    nhis:  ['국민건강보험공단', '건강보험'],
    ei:    ['고용보험'],
    comwel:['근로복지공단'],
    moel:  ['고용노동부'],
    keis:  ['한국고용정보원'],
  };
  return (aliases[needle] ?? []).map(normalizeText);
}

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}
