'use strict';

const assert = require('node:assert/strict');
const { classifyFailure, normalizeStatus } = require('./classify-failure');

const cases = [
  /**
   * @testcase
   * TC ID: QCH-CLS-001
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Passed -> Failed is classified as New Bug + regression
   * Type of Test: Unit / Functional
   * Priority: High
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="failed", previousStatus="passed", recentStatuses=["passed"].
   * Expected Result: Returns failureClassification="New Bug", isRegression=true, isFlaky=false.
   */
  {
    name: 'Passed -> Failed is New Bug + regression',
    input: { currentStatus: 'failed', previousStatus: 'passed', recentStatuses: ['passed'] },
    expect: { failureClassification: 'New Bug', isRegression: true, isFlaky: false },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-002
   * Project: QC Hub
   * Module: Uploader
   * Scenario: First-run Failed (no history) is New Bug, not regression
   * Type of Test: Unit / Functional
   * Priority: High
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="failed", previousStatus=null, recentStatuses=[].
   * Expected Result: Returns failureClassification="New Bug", isRegression=false, isFlaky=false.
   */
  {
    name: 'First-run Failed (no history) is New Bug, not regression',
    input: { currentStatus: 'failed', previousStatus: null, recentStatuses: [] },
    expect: { failureClassification: 'New Bug', isRegression: false, isFlaky: false },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-003
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Failed -> Failed is Existing Known Issue, not regression
   * Type of Test: Unit / Functional
   * Priority: High
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="failed", previousStatus="failed", recentStatuses=["passed","failed"].
   * Expected Result: Returns failureClassification="Existing Known Issue", isRegression=false, isFlaky=false.
   */
  {
    name: 'Failed -> Failed is Existing Known Issue, not regression',
    input: { currentStatus: 'failed', previousStatus: 'failed', recentStatuses: ['passed', 'failed'] },
    expect: { failureClassification: 'Existing Known Issue', isRegression: false, isFlaky: false },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-004
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Passed after Failed has null classification and is not regression
   * Type of Test: Unit / Functional
   * Priority: Medium
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="passed", previousStatus="failed", recentStatuses=["failed"].
   * Expected Result: Returns failureClassification=null, isRegression=false, isFlaky=false.
   */
  {
    name: 'Passed after Failed has null classification and is not regression',
    input: { currentStatus: 'passed', previousStatus: 'failed', recentStatuses: ['failed'] },
    expect: { failureClassification: null, isRegression: false, isFlaky: false },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-005
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Skipped and Blocked have null classification
   * Type of Test: Unit / Functional
   * Priority: Medium
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="blocked", previousStatus="passed", recentStatuses=["passed"].
   * Expected Result: Returns status="blocked", failureClassification=null, isRegression=false, isFlaky=false.
   */
  {
    name: 'Skipped and Blocked have null classification',
    input: { currentStatus: 'blocked', previousStatus: 'passed', recentStatuses: ['passed'] },
    expect: { status: 'blocked', failureClassification: null, isRegression: false, isFlaky: false },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-006
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Oscillating P -> F -> P -> F triggers isFlaky = true (>= 2 transitions)
   * Type of Test: Unit / Edge
   * Priority: High
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="failed", previousStatus="passed", recentStatuses=["passed","failed","passed"].
   * Expected Result: Returns failureClassification="New Bug", isRegression=true, isFlaky=true.
   */
  {
    name: 'Oscillating P -> F -> P -> F triggers isFlaky = true (>= 2 transitions)',
    input: {
      currentStatus: 'failed',
      previousStatus: 'passed',
      recentStatuses: ['passed', 'failed', 'passed'],
    },
    expect: { failureClassification: 'New Bug', isRegression: true, isFlaky: true },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-007
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Oscillating F -> P -> F -> P (current passed) still flags isFlaky = true
   * Type of Test: Unit / Edge
   * Priority: High
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="passed", previousStatus="failed", recentStatuses=["failed","passed","failed"].
   * Expected Result: Returns failureClassification=null, isRegression=false, isFlaky=true.
   */
  {
    name: 'Oscillating F -> P -> F -> P (current passed) still flags isFlaky = true',
    input: {
      currentStatus: 'passed',
      previousStatus: 'failed',
      recentStatuses: ['failed', 'passed', 'failed'],
    },
    expect: { failureClassification: null, isRegression: false, isFlaky: true },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-008
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Flaky window strictly considers last 5 runs (older transitions ignored)
   * Type of Test: Unit / Boundary
   * Priority: Medium
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="passed", previousStatus="passed", recentStatuses=["passed","failed","passed","passed","passed","passed"].
   * Expected Result: Returns failureClassification=null, isRegression=false, isFlaky=false.
   */
  {
    name: 'Window strictly considers last 5 runs (old transitions outside window do not trigger flaky)',
    input: {
      currentStatus: 'passed',
      previousStatus: 'passed',
      recentStatuses: ['passed', 'failed', 'passed', 'passed', 'passed', 'passed'],
    },
    expect: { failureClassification: null, isRegression: false, isFlaky: false },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-009
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Playwright timedOut status normalizes to failed and classifies accurately
   * Type of Test: Unit / Functional
   * Priority: High
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="timedOut", previousStatus="passed", recentStatuses=["passed"].
   * Expected Result: Returns status="failed", failureClassification="New Bug", isRegression=true, isFlaky=false.
   */
  {
    name: 'Playwright timedOut normalizes to failed and classifies accurately',
    input: { currentStatus: 'timedOut', previousStatus: 'passed', recentStatuses: ['passed'] },
    expect: { status: 'failed', failureClassification: 'New Bug', isRegression: true, isFlaky: false },
  },
  /**
   * @testcase
   * TC ID: QCH-CLS-010
   * Project: QC Hub
   * Module: Uploader
   * Scenario: Skipped between two fails still recognizes Existing Known Issue
   * Type of Test: Unit / Edge
   * Priority: Medium
   * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
   * Test Steps: 1. Call classifyFailure with currentStatus="failed", previousStatus="skipped", recentStatuses=["failed","skipped"].
   * Expected Result: Returns failureClassification="Existing Known Issue", isRegression=false, isFlaky=false.
   */
  {
    name: 'Skipped between two fails still recognizes Existing Known Issue',
    input: {
      currentStatus: 'failed',
      previousStatus: 'skipped',
      recentStatuses: ['failed', 'skipped'],
    },
    expect: { failureClassification: 'Existing Known Issue', isRegression: false, isFlaky: false },
  },
];

let passed = 0;
for (const tc of cases) {
  const actual = classifyFailure(tc.input);
  for (const [key, val] of Object.entries(tc.expect)) {
    assert.equal(actual[key], val, `${tc.name}: expected ${key}=${val}, got ${actual[key]}`);
  }
  passed += 1;
}

/**
 * @testcase
 * TC ID: QCH-CLS-011
 * Project: QC Hub
 * Module: Uploader
 * Scenario: normalizeStatus maps Playwright "unexpected" to "failed"
 * Type of Test: Unit / Functional
 * Priority: Medium
 * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
 * Test Steps: 1. Call normalizeStatus("unexpected").
 * Expected Result: Returns "failed".
 */
assert.equal(normalizeStatus('unexpected'), 'failed');
/**
 * @testcase
 * TC ID: QCH-CLS-012
 * Project: QC Hub
 * Module: Uploader
 * Scenario: normalizeStatus maps Playwright "expected" to "passed"
 * Type of Test: Unit / Functional
 * Priority: Medium
 * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
 * Test Steps: 1. Call normalizeStatus("expected").
 * Expected Result: Returns "passed".
 */
assert.equal(normalizeStatus('expected'), 'passed');
/**
 * @testcase
 * TC ID: QCH-CLS-013
 * Project: QC Hub
 * Module: Uploader
 * Scenario: classifyFailure throws Invalid currentStatus error for unrecognized status
 * Type of Test: Unit / Negative
 * Priority: High
 * Preconditions: Node.js runtime is available and qc-hub/uploader/classify-failure.js exports classifyFailure and normalizeStatus.
 * Test Steps: 1. Call classifyFailure({ currentStatus: "nonsense" }).
 * Expected Result: Throws an error matching /Invalid currentStatus/.
 */
assert.throws(() => classifyFailure({ currentStatus: 'nonsense' }), /Invalid currentStatus/);

console.log(`PASS: All ${passed} classify-failure unit test cases passed.`);
