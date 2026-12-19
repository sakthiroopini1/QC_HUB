/**
 * Frontend plain-English QA humanizer.
 * Converts technical Playwright errors, DOM terms, and bug descriptions into
 * easy-to-understand structured blocks for Developers, QC, and Management.
 */

export function stripAnsi(text) {
  return String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
}

export function softenTechnicalJargon(text) {
  let out = stripAnsi(text).trim();
  if (!out) return '';

  const replacements = [
    [/`?aria-invalid="true"`?/gi, 'red invalid borders'],
    [/marks required inputs red invalid borders/gi, 'highlights required fields in red'],
    [/sets red invalid borders/gi, 'highlights required fields in red'],
    [/zero inline helper error messages and zero toast alerts/gi, 'no on-screen error messages or pop-up alerts explaining what is missing'],
    [/zero inline error messages and zero toast alerts/gi, 'no on-screen error messages or pop-up alerts explaining what is missing'],
    [/zero inline\/toast (?:error )?(?:text|message|messages)/gi, 'no on-screen error message or pop-up alert'],
    [/no inline \.Mui-error or toast message/gi, 'no on-screen error message or pop-up alert'],
    [/MUI Select comboboxes/gi, 'dropdown menus'],
    [/MUI Select dropdowns/gi, 'dropdown menus'],
    [/comboboxes/gi, 'dropdown menus'],
    [/spinbutton inputs? with `?required=false`? in the DOM/gi, 'number fields that are not marked as required'],
    [/have `?required=false`? in the DOM/gi, 'are not enforced as required fields'],
    [/empty accessible names \(`?""`?\)/gi, 'missing field labels'],
    [/lack `?aria-label`? or `?<\s*label for\s*>`? attributes,?\s*forcing positional locators \([^)]+\)/gi, 'are missing proper field labels'],
    [/raw translation\/message key/gi, 'raw system text'],
    [/\(caption relevance\)/gi, ''],
    [/\(observe and annotate behavior\)/gi, ''],
    [/#text-field-[a-z0-9_-]+/gi, 'the input field'],
    [/in the DOM/gi, 'on the form'],
  ];

  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/`/g, '').replace(/\s{2,}/g, ' ').trim();
}

export function cleanTestTitle(title) {
  let clean = softenTechnicalJargon(title || '');
  if (clean.includes(' > ')) {
    const parts = clean.split(' > ').map((p) => p.trim()).filter(Boolean);
    clean = parts[parts.length - 1] || clean;
  }
  clean = clean
    .replace(/^[A-Z]{2,8}[-_][A-Z0-9._-]+\s*[:—–-]\s*/i, '')
    .trim();
  return clean || 'Feature check';
}

const RAW_PLAYWRIGHT_PATTERN =
  /TimeoutError|Timeout \d+ms exceeded|strict mode violation|AssertionError|expect\(|locator\(|getBy(?:Role|Label|Text|Placeholder|TestId)\(|Call log:|toBeVisible|toHaveText|toContainText|toHaveURL|toBeTruthy|Received:|at\s+[A-Za-z]:\\/i;

export function isRawPlaywrightError(text) {
  return RAW_PLAYWRIGHT_PATTERN.test(String(text || ''));
}

export function sanitizeForBeginner(text) {
  let out = softenTechnicalJargon(text || '');
  if (!out) return '';
  out = out
    .replace(/Call log:[\s\S]*/i, '')
    .replace(/^\s*at\s+.+$/gm, '')
    .replace(/expect\([^)]*\)\.[a-zA-Z]+\([^)]*\)/g, 'the screen check')
    .replace(/locator\([^)]*\)/gi, 'the screen element')
    .replace(/getBy(?:Role|Label|Text|Placeholder|TestId)\([^)]*\)/gi, 'the field/button on screen')
    .replace(/\bError:\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return out;
}

export function humanizeFailureForUi({ title = '', errorMessage = '', actualResult = '', moduleName = '', expectedResult = '', status = 'failed' } = {}) {
  const raw = stripAnsi(errorMessage || '');
  const expected = expectedResult
    ? sanitizeForBeginner(expectedResult)
    : `${cleanTestTitle(title)}.`;
  const where = moduleName || 'Application Screen';

  // Prefer pre-computed plain-English actual_result stored in the database when clean
  const cleanStoredActual = sanitizeForBeginner(actualResult || '');
  const storedLooksClean = cleanStoredActual && !isRawPlaywrightError(actualResult || '');

  if (status === 'passed') {
    const whatHappened = storedLooksClean
      ? cleanStoredActual
      : 'This check passed, with a known issue note attached for tracking.';
    return {
      where,
      whatHappened,
      expected,
      whatToDo: 'Confirm whether this known issue is still visible or ready to close.',
    };
  }

  if (storedLooksClean) {
    return {
      where,
      whatHappened: cleanStoredActual,
      expected,
      whatToDo: `Open ${where}, follow the Test Steps, compare with the Expected Result, and fix the issue.`,
    };
  }

  const expMatch = raw.match(/Expected(?:\s+(?:string|value|pattern|number|substring))?:\s*(.+)/i);
  const recMatch = raw.match(/Received(?:\s+(?:string|value|number))?:\s*(.+)/i);

  let whatHappened = '';
  let whatToDo = '';

  if (/strict mode violation/i.test(raw)) {
    whatHappened = 'More than one matching button or field appeared on the screen, so it was unclear which control to use.';
    whatToDo = `Check ${where} for duplicate labels or buttons; QC should also narrow the automated step to the exact dialog.`;
  } else if (/toHaveText/i.test(raw)) {
    const expVal = expMatch ? sanitizeForBeginner(expMatch[1].replace(/^["']|["']$/g, '')).slice(0, 80) : '';
    const recVal = recMatch ? sanitizeForBeginner(recMatch[1].replace(/^["']|["']$/g, '')).slice(0, 80) : '';
    whatHappened =
      expVal && recVal
        ? `The text shown on screen did not match — it showed "${recVal}" instead of "${expVal}".`
        : 'The text displayed on the screen did not match the expected wording.';
    whatToDo = `Open ${where}, follow the Test Steps, and update the displayed label or message to match the Expected Result.`;
  } else if (/toContainText/i.test(raw)) {
    const expVal = expMatch ? sanitizeForBeginner(expMatch[1].replace(/^["']|["']$/g, '')).slice(0, 80) : '';
    const recVal = recMatch ? sanitizeForBeginner(recMatch[1].replace(/^["']|["']$/g, '')).slice(0, 80) : '';
    whatHappened =
      expVal && recVal
        ? `The screen text was missing "${expVal}" (it showed "${recVal}" instead).`
        : expVal
        ? `The screen did not include the expected text "${expVal}".`
        : 'An expected piece of text or confirmation message was missing from the screen.';
    whatToDo = `Open ${where}, follow the Test Steps, and check why the expected text did not appear on screen.`;
  } else if (/toBeVisible/i.test(raw)) {
    whatHappened = 'An expected field, alert, table row, or section did not appear on the screen.';
    whatToDo = `Open ${where}, follow the Test Steps, and verify why the expected message or element did not show up.`;
  } else if (/TimeoutError|Timeout \d+ms exceeded|timed out|waiting for/i.test(raw)) {
    whatHappened = 'The screen took too long to respond, or an expected button, field, dropdown option, or confirmation message did not appear in time.';
    whatToDo = `Follow the Test Steps manually on ${where} and check if the screen loaded slowly or an API request failed.`;
  } else if (/Cannot read properties of undefined|TypeError|ReferenceError/i.test(raw)) {
    whatHappened = 'A required screen element or prerequisite data value was missing before the check could finish.';
    whatToDo = `Verify the prerequisite data exists on ${where} and check if the screen layout changed recently.`;
  } else if (/toBeTruthy|Received:\s*false/i.test(raw)) {
    whatHappened = `The expected screen rule was not met — "${expected.replace(/\.$/, '')}".`;
    whatToDo = `Follow the Test Steps in ${where} and update the screen validation or UI logic to match the Expected Result.`;
  } else if (expMatch && recMatch) {
    const expVal = sanitizeForBeginner(expMatch[1].replace(/^["']|["']$/g, '')).slice(0, 80);
    const recVal = sanitizeForBeginner(recMatch[1].replace(/^["']|["']$/g, '')).slice(0, 80);
    if (/^(true|false|0|null|undefined)$/i.test(recVal) && /^(true|false)$/i.test(expVal)) {
      whatHappened = `The screen did not match the expected rule ("${expected.replace(/\.$/, '')}").`;
    } else {
      whatHappened = `The screen showed "${recVal}" instead of "${expVal}".`;
    }
    whatToDo = `Open ${where}, repeat the Test Steps, and check why the value displays "${recVal}" instead of "${expVal}".`;
  } else if (/toHaveURL/i.test(raw)) {
    whatHappened = 'The page stayed on the form instead of moving to the expected next screen after saving.';
    whatToDo = 'Try saving a valid entry on this screen and check whether a validation rule or server error blocked the save.';
  } else if (/toBeVisible/i.test(raw)) {
    whatHappened = 'An expected field, alert, table row, or section did not appear on the screen.';
    whatToDo = `Open ${where}, follow the Test Steps, and verify why the expected message or element did not show up.`;
  } else if (/toBeDisabled|toBeEnabled/i.test(raw)) {
    whatHappened = 'A button or form field was active or locked when it should not have been.';
    whatToDo = `Check the field or button enabled/read-only state on ${where} and align it with the Expected Result.`;
  } else if (raw) {
    const firstLine = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('at ') && !l.startsWith('Call log:') && !/^expect\(|^locator\(/i.test(l));
    whatHappened = sanitizeForBeginner(firstLine || '').slice(0, 200) || 'The screen did not behave as expected.';
    whatToDo = `Reproduce this action on ${where} using the Test Steps and compare with the Expected Result.`;
  } else {
    whatHappened = 'The screen did not behave as expected during this check.';
    whatToDo = `Open ${where} and follow the Test Steps to reproduce and fix the issue.`;
  }

  return { where, whatHappened, expected, whatToDo };
}

/**
 * Parses a bug record into all beginner-friendly structured fields
 * (TC ID, Project, Module, Scenario, Type of Test, Priority, Preconditions,
 * Test Steps, Expected Result, Actual Result, What to Fix)
 * seamlessly supporting both new dedicated columns and legacy rows.
 */
export function parseBugGuidance(bug) {
  const fullDesc = String(bug?.description || '');
  const techSplit = fullDesc.split(/\n*---\s*Technical Details\s*---\n*/i);
  const rawDesc = techSplit[0] || '';
  const embeddedRawError = stripAnsi(techSplit[1] || '').trim();
  const rawSteps = String(bug?.repro_steps || '');

  const whereMatch = rawDesc.match(/^Where:\s*(.+)$/im);
  const whatHappenedMatch = rawDesc.match(/^What happened:\s*(.+)$/im);
  const whatMatch = rawDesc.match(/^What is happening:\s*([\s\S]+)$/im);
  const descExpectedMatch = rawDesc.match(/^Expected:\s*(.+)$/im);
  const descActualMatch = rawDesc.match(/^Actual:\s*([\s\S]+)$/im);
  const expMatch = rawSteps.match(/^Expected:\s*(.+)$/im);
  const todoMatch = rawSteps.match(/^What to do:\s*([\s\S]+)$/im);

  const projectName = bug?.project?.name || '—';
  const moduleName = bug?.module?.name || 'General';
  const defaultWhere = [bug?.project?.name, bug?.module?.name, bug?.screen?.name]
    .filter(Boolean)
    .join(' › ');

  const where = whereMatch ? whereMatch[1].trim() : defaultWhere || 'Application Screen';
  const tcId = (bug?.tc_id || '').trim() || bug?.test_case?.test_code || bug?.bug_key || '—';
  const scenario = (bug?.scenario || '').trim() || bug?.test_case?.scenario || bug?.title || '—';
  const testType = (bug?.test_type || '').trim() || bug?.test_case?.test_type || bug?.category || 'Functional';
  const priority = bug?.priority || bug?.severity || bug?.test_case?.priority || 'Medium';
  const preconditions =
    (bug?.preconditions || '').trim() ||
    bug?.test_case?.preconditions ||
    `User is signed in to ${projectName} and navigates to ${where}.`;
  const testSteps =
    (bug?.test_steps || '').trim() ||
    bug?.test_case?.test_steps ||
    `1. Open ${where}.\n2. Reproduce the scenario: "${scenario}".\n3. Compare the screen behavior against the Expected Result.`;

  const expected =
    (bug?.expected_result || '').trim() ||
    bug?.test_case?.expected_result ||
    (descExpectedMatch ? descExpectedMatch[1].trim() : '') ||
    (expMatch ? expMatch[1].trim() : 'The screen should validate inputs and save or display data accurately without errors.');

  const rawActualCandidate =
    (bug?.actual_result || '').trim() ||
    (descActualMatch ? descActualMatch[1].trim() : '') ||
    (whatHappenedMatch ? whatHappenedMatch[1].trim() : '') ||
    (whatMatch ? whatMatch[1].trim() : rawDesc);

  const testResultRawError = stripAnsi(bug?.test_result?.error_message || '').trim();
  const detectedRawError =
    embeddedRawError ||
    (isRawPlaywrightError(testResultRawError) ? testResultRawError : '') ||
    (isRawPlaywrightError(rawActualCandidate) ? stripAnsi(rawActualCandidate).trim() : '') ||
    (isRawPlaywrightError(rawDesc) ? stripAnsi(rawDesc).trim() : '');

  let whatHappened = '';
  let derivedWhatToDo = '';
  if (isRawPlaywrightError(rawActualCandidate)) {
    const humanized = humanizeFailureForUi({
      title: scenario,
      errorMessage: rawActualCandidate,
      moduleName: where,
      expectedResult: expected,
      status: 'failed',
    });
    whatHappened = humanized.whatHappened;
    derivedWhatToDo = humanized.whatToDo;
  } else {
    whatHappened = sanitizeForBeginner(rawActualCandidate) || 'Issue observed during quality check.';
  }

  const whatToDo = todoMatch
    ? sanitizeForBeginner(todoMatch[1].trim())
    : rawSteps && !expMatch
    ? sanitizeForBeginner(rawSteps)
    : derivedWhatToDo ||
      `Open ${where}, follow the Test Steps above, apply the fix so it matches the Expected Result, and mark Ready for Retest.`;

  return {
    tcId,
    projectName,
    moduleName,
    scenario,
    testType,
    priority,
    preconditions,
    testSteps,
    where,
    whatHappened,
    actualResult: whatHappened,
    expected,
    whatToDo,
    rawError: detectedRawError,
  };
}
