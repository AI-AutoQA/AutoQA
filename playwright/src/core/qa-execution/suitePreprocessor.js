const FLOW_REF_RE = /\$\{flow\.([^}]+)\}/g;

/**
 * Normalize reusable and data-driven suite features into plain scenarios.
 *
 * Supported input additions:
 * - suite.flows[flowId] = Step[] | { steps: Step[] }
 * - step: { type: 'flow', flowRef, data?: object }
 * - scenario.flowRef / scenario.flowRefs
 * - suite.dataSets[dataSetId] = Row[] | { rows: Row[] }
 * - scenario.dataSetRef or scenario.dataRows
 */
export function prepareSuiteForExecution(suite) {
  if (!suite || typeof suite !== 'object') return { suite, stats: emptyStats(), warnings: [] };

  const stats = emptyStats();
  const warnings = [];
  const flowExpandedSuite = expandFlowsInSuite(suite, stats);
  const dataExpandedSuite = expandDataDrivenScenarios(flowExpandedSuite, stats, warnings);

  return {
    suite: {
      ...dataExpandedSuite,
      executionPlan: {
        ...(dataExpandedSuite.executionPlan ?? {}),
        preprocessed: true,
        flowExpansionCount: stats.flowExpansionCount,
        dataDrivenScenarioCount: stats.dataDrivenScenarioCount,
        sourceScenarioCount: stats.sourceScenarioCount,
        executableScenarioCount: stats.executableScenarioCount,
      },
    },
    stats,
    warnings,
  };
}

function emptyStats() {
  return {
    sourceScenarioCount: 0,
    executableScenarioCount: 0,
    flowExpansionCount: 0,
    dataDrivenScenarioCount: 0,
  };
}

function expandFlowsInSuite(suite, stats) {
  const scenarios = Array.isArray(suite.scenarios) ? suite.scenarios : [];
  return {
    ...suite,
    scenarios: scenarios.map(scenario => expandScenarioFlows(scenario, suite.flows ?? {}, stats)),
  };
}

function expandScenarioFlows(scenario, flows, stats) {
  const scenarioFlowSteps = scenarioFlowRefs(scenario).map((flowRef, index) => ({
    type: 'flow',
    stepId: `flow-${index + 1}`,
    flowRef,
    data: scenario.flowData?.[flowRef] ?? scenario.flowData ?? {},
  }));
  const rawSteps = [
    ...scenarioFlowSteps,
    ...(Array.isArray(scenario.steps) ? scenario.steps : []),
  ];

  return {
    ...scenario,
    steps: expandFlowSteps(rawSteps, flows, stats),
  };
}

function scenarioFlowRefs(scenario) {
  if (Array.isArray(scenario.flowRefs)) return scenario.flowRefs.filter(Boolean);
  if (scenario.flowRef) return [scenario.flowRef];
  return [];
}

function expandFlowSteps(steps, flows, stats, depth = 0) {
  if (depth > 5) throw preprocessError('flow nesting depth exceeded (max 5)');

  const expanded = [];
  for (const [index, step] of steps.entries()) {
    const flowRef = step?.flowRef ?? (step?.type === 'flow' ? step?.name : null);
    if (step?.type !== 'flow' && !flowRef) {
      expanded.push(step);
      continue;
    }

    if (!flowRef) throw preprocessError(`flow step at index ${index} is missing flowRef`);
    const flowSteps = resolveFlowSteps(flows, flowRef);
    const flowData = step.data ?? step.params ?? {};
    const prefix = step.stepId ?? safeToken(flowRef);
    const materialized = flowSteps.map((flowStep, childIndex) => {
      const next = applyFlowParams(flowStep, flowData);
      return {
        ...next,
        stepId: next.stepId ? `${prefix}.${next.stepId}` : `${prefix}.${childIndex + 1}`,
        sourceFlowRef: flowRef,
      };
    });
    stats.flowExpansionCount++;
    expanded.push(...expandFlowSteps(materialized, flows, stats, depth + 1));
  }
  return expanded;
}

function resolveFlowSteps(flows, flowRef) {
  const flow = flows?.[flowRef];
  if (!flow) throw preprocessError(`flowRef "${flowRef}" is not defined in suite.flows`);
  const steps = Array.isArray(flow) ? flow : flow.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    throw preprocessError(`flowRef "${flowRef}" must define a non-empty steps array`);
  }
  return steps;
}

function applyFlowParams(value, flowData) {
  if (typeof value === 'string') {
    return value.replace(FLOW_REF_RE, (match, rawKey) => {
      const replacement = deepGet(flowData, rawKey.trim());
      return replacement === undefined || replacement === null ? match : String(replacement);
    });
  }
  if (Array.isArray(value)) return value.map(item => applyFlowParams(item, flowData));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, applyFlowParams(item, flowData)]));
}

function expandDataDrivenScenarios(suite, stats, warnings) {
  const sourceScenarios = Array.isArray(suite.scenarios) ? suite.scenarios : [];
  stats.sourceScenarioCount = sourceScenarios.length;

  const scenarios = [];
  for (const scenario of sourceScenarios) {
    const rows = resolveScenarioRows(suite, scenario);
    if (!rows) {
      scenarios.push(scenario);
      continue;
    }

    if (rows.length === 0) {
      warnings.push(`[scenario ${scenario.scenarioId ?? 'unknown'}] dataSetRef/dataRows resolved to an empty row set`);
      continue;
    }

    for (const [index, row] of rows.entries()) {
      scenarios.push(materializeDataRowScenario(scenario, row, index));
      stats.dataDrivenScenarioCount++;
    }
  }

  stats.executableScenarioCount = scenarios.length;
  return { ...suite, scenarios };
}

function resolveScenarioRows(suite, scenario) {
  if (Array.isArray(scenario.dataRows)) return scenario.dataRows;
  if (!scenario.dataSetRef) return null;

  const dataSet = suite.dataSets?.[scenario.dataSetRef];
  if (!dataSet) throw preprocessError(`dataSetRef "${scenario.dataSetRef}" is not defined in suite.dataSets`);
  if (Array.isArray(dataSet)) return dataSet;
  if (Array.isArray(dataSet.rows)) return dataSet.rows;
  if (Array.isArray(dataSet.data)) return dataSet.data;
  if (Array.isArray(dataSet.values)) return dataSet.values;
  throw preprocessError(`dataSetRef "${scenario.dataSetRef}" must be an array or contain rows[]`);
}

function materializeDataRowScenario(scenario, row, index) {
  const rowData = normalizeRowData(row);
  const rowId = rowIdFor(row, index);
  const rowLabel = rowLabelFor(row, rowId);
  const baseId = scenario.scenarioId ?? 'scenario';
  const nextId = `${baseId}__${safeToken(rowId)}`;
  const { dataSetRef, dataRows, ...baseScenario } = scenario;

  return {
    ...baseScenario,
    scenarioId: nextId,
    ...(scenario.name !== undefined ? { name: appendLabel(scenario.name, rowLabel) } : {}),
    ...(scenario.title !== undefined ? { title: appendLabel(scenario.title, rowLabel) } : {}),
    tags: [...new Set([...(scenario.tags ?? []), ...(Array.isArray(row?.tags) ? row.tags : []), 'data-driven'])],
    data: {
      ...(scenario.data ?? {}),
      ...rowData,
    },
    dataDriven: {
      sourceScenarioId: baseId,
      dataSetRef: dataSetRef ?? null,
      rowId: String(rowId),
      rowIndex: index,
      rowLabel,
    },
  };
}

function normalizeRowData(row) {
  if (!row || typeof row !== 'object') return { value: row };
  if (row.data && typeof row.data === 'object' && !Array.isArray(row.data)) return row.data;
  const excluded = new Set(['id', 'name', 'label', 'title', 'description', 'tags', 'data']);
  return Object.fromEntries(Object.entries(row).filter(([key]) => !excluded.has(key)));
}

function rowIdFor(row, index) {
  return row?.id ?? row?.name ?? row?.label ?? row?.title ?? `row-${index + 1}`;
}

function rowLabelFor(row, rowId) {
  return String(row?.label ?? row?.name ?? row?.title ?? rowId);
}

function appendLabel(value, label) {
  const base = String(value ?? '').trim();
  return base ? `${base} [${label}]` : `[${label}]`;
}

function safeToken(value) {
  const token = String(value ?? 'row').replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_');
  return token.slice(0, 80) || 'row';
}

function deepGet(value, path) {
  return String(path).split('.').reduce((current, key) => {
    if (current == null || typeof current !== 'object') return undefined;
    return current[key];
  }, value);
}

function preprocessError(message) {
  const err = new Error(message);
  err.preprocessErrors = [message];
  return err;
}