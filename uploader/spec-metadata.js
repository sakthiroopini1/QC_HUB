'use strict';

/**
 * Parses structured `@testcase` JSDoc metadata blocks from project spec files
 * so QC Hub uploaders automatically populate all 9 canonical test case fields:
 *   TC ID, Project, Module, Scenario, Type of Test, Priority,
 *   Preconditions, Test Steps, Expected Result.
 */

const fs = require('node:fs');
const path = require('node:path');

const VALID_PRIORITIES = new Set(['Critical', 'High', 'Medium', 'Low']);

function normalizePriority(val) {
  const clean = String(val || '').trim();
  const match = clean.match(/\b(Critical|High|Medium|Low)\b/i);
  if (!match) return 'Medium';
  const normalized = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
  return VALID_PRIORITIES.has(normalized) ? normalized : 'Medium';
}

function parseTestCaseBlocksFromSource(source, relSpec = '') {
  const blocks = source.match(/\/\*\*\r?\n[ \t]*\* @testcase\b[\s\S]*?\*\//g) || [];
  const results = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*\/\*\*?/, '').replace(/\*\/\s*$/, '').replace(/^\s*\*\s?/, ''))
      .filter((l) => l.trim() !== '@testcase');

    const record = {
      tcId: '',
      project: '',
      module: '',
      scenario: '',
      testType: '',
      priority: 'Medium',
      preconditions: '',
      testSteps: '',
      expectedResult: '',
      specFile: relSpec,
    };

    const fieldMap = {
      'tc id': 'tcId',
      project: 'project',
      module: 'module',
      scenario: 'scenario',
      'type of test': 'testType',
      priority: 'priority',
      preconditions: 'preconditions',
      'test steps': 'testSteps',
      'expected result': 'expectedResult',
    };

    let currentKey = null;
    for (const line of lines) {
      const m = line.match(/^\s*([A-Za-z ]+?):\s*(.*)$/);
      if (m && fieldMap[m[1].trim().toLowerCase()]) {
        currentKey = fieldMap[m[1].trim().toLowerCase()];
        const val = m[2].trim();
        record[currentKey] = val;
      } else if (currentKey && line.trim()) {
        record[currentKey] = record[currentKey]
          ? `${record[currentKey]}\n${line.trim()}`
          : line.trim();
      }
    }

    if (record.tcId) {
      record.priority = normalizePriority(record.priority);
      results.push(record);
    }
  }

  return results;
}

function loadProjectSpecMetadata(projectDir) {
  const byTcId = new Map();
  const byScenarioKey = new Map();
  const testsRoot = path.join(projectDir, 'tests');
  const roots = fs.existsSync(testsRoot) ? [testsRoot] : [projectDir];

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(spec|test|setup)\.[jt]s$/i.test(entry.name)) {
        const rel = path.relative(projectDir, full).replace(/\\/g, '/');
        const src = fs.readFileSync(full, 'utf8');
        const parsed = parseTestCaseBlocksFromSource(src, rel);
        for (const tc of parsed) {
          byTcId.set(tc.tcId.toUpperCase(), tc);
          if (tc.scenario) {
            byScenarioKey.set(tc.scenario.toLowerCase().slice(0, 80), tc);
          }
        }
      }
    }
  }

  for (const r of roots) walk(r);
  return { byTcId, byScenarioKey };
}

function lookupSpecMetadata(index, { testCode = '', title = '' } = {}) {
  if (!index) return null;
  if (testCode) {
    const direct = index.byTcId.get(String(testCode).trim().toUpperCase());
    if (direct) return direct;
  }
  // Try full ID with dot/decimal (e.g., XM-01.1) or compound ID (e.g., SI-01 & SI-18)
  const rawTitle = String(title || '');
  const lastSegment = rawTitle.includes(' > ') ? rawTitle.split(' > ').pop().trim() : rawTitle.trim();
  const idMatch = lastSegment.match(/^\[?([A-Z]{2,10}[-_][A-Z0-9._-]+(?:\s*(?:&|,)\s*[A-Z]{2,10}[-_][A-Z0-9._-]+)*)\]?/);
  if (idMatch) {
    const byExtracted = index.byTcId.get(idMatch[1].replace(/\s+/g, ' ').trim().toUpperCase());
    if (byExtracted) return byExtracted;
  }
  const simpleMatch = rawTitle.match(/\b([A-Z]{2,10}[-_][A-Z0-9._-]+)\b/);
  if (simpleMatch) {
    const bySimple = index.byTcId.get(simpleMatch[1].toUpperCase());
    if (bySimple) return bySimple;
  }
  // Fallback match by normalized scenario text (for looped specs like input-field-validation)
  const cleanKey = lastSegment.toLowerCase().slice(0, 80);
  if (cleanKey && index.byScenarioKey.has(cleanKey)) {
    return index.byScenarioKey.get(cleanKey);
  }
  return null;
}

module.exports = {
  loadProjectSpecMetadata,
  lookupSpecMetadata,
  normalizePriority,
  parseTestCaseBlocksFromSource,
};
