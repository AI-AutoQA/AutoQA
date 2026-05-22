import express from 'express';

import { validateSuite } from '../../core/qa/validator.js';
import { parseCodegenActionSequence } from '../../core/training/codegenParser.js';
import { CandidateValidationError, saveCodegenCandidate, saveCodegenDraft } from '../../core/training/sampleWriter.js';
import { attachAnalysisMatches } from '../../core/training/selectorMatcher.js';
import { buildSuiteFromActionSequence } from '../../core/training/suiteBuilder.js';

const router = express.Router();

router.post('/training/codegen/parse', (req, res) => {
  const {
    sourceCode,
    codegenCommand = 'npx playwright codegen',
    baseURL = null,
    browserName = null,
    analysisReport = null,
  } = req.body ?? {};

  if (typeof sourceCode !== 'string' || sourceCode.trim() === '') {
    return res.status(400).json({ status: 'error', error: 'Request body must include non-empty sourceCode' });
  }

  try {
    const parsed = parseCodegenActionSequence({ sourceCode, codegenCommand, baseURL, browserName });
    const { actionSequence, selectorMatchReport } = analysisReport
      ? attachAnalysisMatches(parsed, analysisReport)
      : { actionSequence: parsed, selectorMatchReport: null };
    const { suite, conversionReport } = buildSuiteFromActionSequence(actionSequence, { analysisReport, baseURL });
    const suiteValidation = validateSuite(suite, { analysisReport });

    res.json({
      status: 'ok',
      actionSequence,
      selectorMatchReport,
      suitePreview: suite,
      conversionReport,
      suiteValidation,
    });
  } catch (err) {
    res.status(422).json({ status: 'parse_failed', error: err.message });
  }
});

router.post('/training/codegen/save-candidate', async (req, res) => {
  try {
    const result = await saveCodegenCandidate(req.body ?? {});
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof CandidateValidationError) {
      return res.status(422).json({
        status: 'rejected',
        error: err.message,
        validationErrors: err.validationErrors ?? [],
      });
    }
    res.status(500).json({ status: 'error', error: err.message });
  }
});

router.post('/training/codegen/save-draft', async (req, res) => {
  try {
    const result = await saveCodegenDraft(req.body ?? {});
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof CandidateValidationError) {
      return res.status(422).json({
        status: 'rejected',
        error: err.message,
        validationErrors: err.validationErrors ?? [],
      });
    }
    res.status(500).json({ status: 'error', error: err.message });
  }
});

export default router;
