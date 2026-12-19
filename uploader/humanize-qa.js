'use strict';

/**
 * Shared plain-English humanizer for QC Hub CLI uploaders and backfill scripts.
 * Translates raw Playwright errors, DOM jargon, and technical bug notes into
 * clear, friendly guidance for Developers, QC, and Management:
 *   - Where it happens
 *   - What is happening
 *   - What is expected
 *   - What needs to be done
 */

function stripAnsi(text) {
  return String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
}

/**
 * Replaces low-level DOM / Playwright / MUI technical jargon with clear English.
 */
function softenTechnicalJargon(text) {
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
    [/combobox "([^"]+)"/gi, '"$1" dropdown'],
    [/comboboxes/gi, 'dropdown menus'],
    [/\s*&\s*\[invalid\]/gi, ' and shows as invalid'],
    [/passes `?fromQuickCreate=true&parentId=\.\.\.`? in the URL,?\s*but/gi, 'opens the form, but'],
    [/`?word-break:\s*break-word`?/gi, 'proper text wrapping'],
    [/`?text-overflow:\s*ellipsis`?/gi, 'clean "..." truncation'],
    [/`?line-clamp`?\s*\/\s*ellipsis/gi, 'a clean 2-line preview with "..."'],
    [/`?button "([^"]+)"`?/gi, '"$1" button'],
    [/spinbutton inputs? with `?required=false`? in the DOM/gi, 'number fields that are not marked as required'],
    [/have `?required=false`? in the DOM/gi, 'are not enforced as required fields'],
    [/empty accessible names \(`?""`?\)/gi, 'missing field labels'],
    [/lack `?aria-label`? or `?<\s*label for\s*>`? attributes,?\s*forcing positional locators \([^)]+\)/gi, 'are missing proper field labels, which affects accessibility and automated checks'],
    [/raw translation\/message key/gi, 'raw system text'],
    [/\(caption relevance\)/gi, ''],
    [/\(observe and annotate behavior\)/gi, ''],
    [/\(Accessibility Defect\)/gi, '(Accessibility)'],
    [/\(Minor UI Bug\)/gi, '(UI Text)'],
    [/\(UI Label Bug\)/gi, '(Label Issue)'],
    [/\(Bug if Save Allowed \/ Defect if Blocked\)/gi, ''],
    [/\(confirmed via failure video on [^)]+\)/gi, ''],
    [/`#text-field-[a-z0-9_-]+`/gi, 'the input field'],
    [/#text-field-[a-z0-9_-]+/gi, 'the input field'],
    [/in the DOM/gi, 'on the form'],
  ];

  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }

  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Cleans a Playwright test title into a friendly plain-English expectation.
 */
function cleanTestTitleToExpected(title) {
  let clean = softenTechnicalJargon(title || '');
  // Drop suite breadcrumbs before last ">" if long
  if (clean.includes(' > ')) {
    const parts = clean.split(' > ').map((p) => p.trim()).filter(Boolean);
    clean = parts[parts.length - 1] || clean;
  }
  // Remove leading test codes like "PO_ADD_071:" or "XM-01.2 —"
  clean = clean
    .replace(/^[A-Z]{2,8}[-_][A-Z0-9._-]+\s*[:—–-]\s*/i, '')
    .replace(/^Verify\s+/i, 'Should verify ')
    .trim();

  if (!clean) return 'The screen and action should complete cleanly without errors.';
  return clean.charAt(0).toUpperCase() + clean.slice(1).replace(/\.?$/, '.');
}

/**
 * Strips any leaked technical stack traces, Playwright locators, or assertion syntax
 * so a fresher developer ONLY sees clear, plain-English observations.
 */
function sanitizeForBeginner(text) {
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

/**
 * Converts a raw Playwright error_message + test title into structured plain-English fields
 * understandable by any fresher developer (zero raw stack traces or technical logs).
 */
function humanizePlaywrightFailure({
  title = '',
  errorMessage = '',
  moduleName = '',
  status = 'failed',
  expectedResult = '',
  annotationNote = '',
} = {}) {
  const raw = stripAnsi(errorMessage || '');
  const expected = expectedResult
    ? sanitizeForBeginner(expectedResult)
    : cleanTestTitleToExpected(title);
  const where = moduleName ? `${moduleName}` : 'Application Screen';
  const cleanNote = sanitizeForBeginner(annotationNote || '');

  if (status === 'passed') {
    const passedActual = cleanNote
      ? `The screen completed the flow, but an issue was noted: ${cleanNote}`
      : 'Worked as expected — all checks on this screen passed cleanly.';
    return {
      whereItHappens: where,
      whatHappened: passedActual,
      actualResult: passedActual,
      whatIsExpected: expected,
      whatToDo: cleanNote
        ? `Open ${where}, verify the noted issue (${cleanNote}), fix it, and retest.`
        : 'No fix required.',
    };
  }

  if (status === 'skipped') {
    const skippedActual = 'This check was skipped during the run (for example, optional credentials or prerequisite data were not configured).';
    return {
      whereItHappens: where,
      whatHappened: skippedActual,
      actualResult: skippedActual,
      whatIsExpected: expected,
      whatToDo: 'Check whether the required test account or prerequisite step is configured, then re-run.',
    };
  }

  if (status === 'blocked') {
    const blockedActual = 'This check could not run because an earlier required step or screen failed first.';
    return {
      whereItHappens: where,
      whatHappened: blockedActual,
      actualResult: blockedActual,
      whatIsExpected: expected,
      whatToDo: `Fix the earlier failing screen in ${where} first, then retest this scenario.`,
    };
  }

  // Extract Expected / Received values if present in Playwright assertion errors
  const expMatch = raw.match(/Expected(?:\s+(?:string|value|pattern|number|substring))?:\s*(.+)/i);
  const recMatch = raw.match(/Received(?:\s+(?:string|value|number))?:\s*(.+)/i);

  let whatHappened = '';
  let whatToDo = '';

  if (/strict mode violation/i.test(raw)) {
    whatHappened = 'More than one matching button or field appeared on the screen at the same time, so the page could not tell which control to use.';
    whatToDo = `Open ${where} and check if duplicate buttons or labels exist on the page; QC should also narrow the selector to the exact dialog/section.`;
  } else if (/toHaveText/i.test(raw)) {
    const expVal = expMatch ? sanitizeForBeginner(expMatch[1].replace(/^["']|["']$/g, '')).slice(0, 90) : '';
    const recVal = recMatch ? sanitizeForBeginner(recMatch[1].replace(/^["']|["']$/g, '')).slice(0, 90) : '';
    whatHappened =
      expVal && recVal
        ? `The text shown on screen did not match — it showed "${recVal}" instead of "${expVal}".`
        : 'The text displayed on the screen did not match the expected wording.';
    whatToDo = `Open ${where}, follow the test steps, and update the displayed label, status, or message text to match the Expected Result.`;
  } else if (/toContainText/i.test(raw)) {
    const expVal = expMatch ? sanitizeForBeginner(expMatch[1].replace(/^["']|["']$/g, '')).slice(0, 90) : '';
    const recVal = recMatch ? sanitizeForBeginner(recMatch[1].replace(/^["']|["']$/g, '')).slice(0, 90) : '';
    whatHappened =
      expVal && recVal
        ? `The screen text was missing "${expVal}" (it showed "${recVal}" instead).`
        : expVal
        ? `The screen did not include the expected text "${expVal}".`
        : 'An expected piece of text or confirmation message was missing from the screen.';
    whatToDo = `Open ${where}, follow the test steps, and confirm why the expected text was not rendered on screen.`;
  } else if (/toBeVisible/i.test(raw)) {
    whatHappened = 'An expected field, button, alert message, or table row did not appear on the screen.';
    whatToDo = `Open ${where}, follow the test steps, and verify why the expected element or confirmation message is not visible.`;
  } else if (/TimeoutError|Timeout \d+ms exceeded|timed out|waiting for/i.test(raw)) {
    whatHappened = 'The screen took too long to respond, or an expected button, field, dropdown option, or confirmation message never appeared.';
    whatToDo = `Open ${where} and follow the test steps manually. Check if the page loaded slowly, a button/dropdown failed to open, or an API call failed in the browser Network tab.`;
  } else if (/Cannot read properties of undefined|TypeError|ReferenceError/i.test(raw)) {
    whatHappened = 'A required screen element or prerequisite data value was missing before the check could complete.';
    whatToDo = `Verify the prerequisite data exists on ${where} and check whether the screen layout changed recently.`;
  } else if (/toBeTruthy|Received:\s*false/i.test(raw)) {
    const customMsg = raw.match(/Error:\s*([^\n]+?)\n\s*expect\(/i);
    if (customMsg && customMsg[1] && !/expect\(/i.test(customMsg[1])) {
      whatHappened = `The screen failed this check: ${sanitizeForBeginner(customMsg[1])}.`;
    } else {
      whatHappened = `The expected screen condition was not met — the feature did not behave as described in "${expected.replace(/\.$/, '')}".`;
    }
    whatToDo = `Follow the numbered test steps in ${where}, compare the screen output against the Expected Result, and fix the mismatched UI or validation logic.`;
  } else if (expMatch && recMatch) {
    const expVal = sanitizeForBeginner(expMatch[1].replace(/^["']|["']$/g, '')).slice(0, 90);
    const recVal = sanitizeForBeginner(recMatch[1].replace(/^["']|["']$/g, '')).slice(0, 90);
    if (/^(true|false|0|null|undefined)$/i.test(recVal) && /^(true|false)$/i.test(expVal)) {
      whatHappened = `The screen did not match the expected rule ("${expected.replace(/\.$/, '')}").`;
    } else {
      whatHappened = `The screen displayed "${recVal}" instead of the expected "${expVal}".`;
    }
    whatToDo = `Open ${where}, repeat the test steps, and check why the saved or displayed value shows "${recVal}" instead of "${expVal}".`;
  } else if (/toHaveURL/i.test(raw)) {
    whatHappened = 'After saving or clicking the action, the page stayed on the current screen instead of navigating to the expected next page.';
    whatToDo = `Open ${where}, submit a valid form, and check if a validation rule or server error prevented the redirect.`;
  } else if (/toBeVisible/i.test(raw)) {
    whatHappened = 'An expected message, field, table row, or section did not appear on the screen.';
    whatToDo = `Open ${where}, follow the test steps, and check why the expected element or confirmation message is not shown.`;
  } else if (/toBeDisabled|toBeEnabled/i.test(raw)) {
    whatHappened = 'A button or input field was editable/clickable when it should be locked, or locked when it should be active.';
    whatToDo = `Open ${where} and update the field/button enabled or read-only rule to match the Expected Result.`;
  } else if (/overflow|clip|wrap|boundingBox|width|height/i.test(raw)) {
    whatHappened = 'Text or a form field overflowed, wrapped awkwardly, or clipped outside its container on screen.';
    whatToDo = `Open ${where} at desktop width (1440×900), inspect the layout/CSS spacing of the affected column or modal, and fix the overflow/wrapping.`;
  } else {
    const firstCleanLine = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(
        (l) =>
          l &&
          !l.startsWith('at ') &&
          !l.startsWith('Call log:') &&
          !/^expect\(|^locator\(|^Received:|^Expected:/i.test(l)
      );
    const softened = sanitizeForBeginner(firstCleanLine || '').slice(0, 220);
    whatHappened =
      cleanNote ||
      (softened && !/timed out|protocol error|target closed/i.test(softened)
        ? softened
        : `The screen did not match the expected behavior: ${expected}`);
    whatToDo = `Follow the numbered test steps in ${where}, observe the actual screen behavior, and update the UI or validation logic so it matches the Expected Result.`;
  }

  const finalActual = cleanNote && !whatHappened.includes(cleanNote)
    ? `${whatHappened} Observed detail: ${cleanNote}`
    : whatHappened;

  return {
    whereItHappens: where,
    whatHappened: finalActual,
    actualResult: finalActual,
    whatIsExpected: expected,
    whatToDo,
    rawError: raw.trim(),
  };
}

/**
 * Formats a clean, scannable plain-English bug description with an optional
 * separated Technical Details section for the raw Playwright error trace.
 */
function formatPlainEnglishBugDescription({
  whatHappened = '',
  expected = '',
  actual = '',
  rawError = '',
} = {}) {
  const cleanWhat = sanitizeForBeginner(whatHappened) || 'The screen did not behave as expected.';
  const cleanExpected =
    sanitizeForBeginner(expected) || 'The action should complete cleanly without errors.';
  const cleanActual = sanitizeForBeginner(actual) || cleanWhat;
  const cleanRaw = stripAnsi(rawError || '').trim();

  let formatted = [
    `What happened: ${cleanWhat}`,
    `Expected: ${cleanExpected}`,
    `Actual: ${cleanActual}`,
  ].join('\n');

  if (cleanRaw && cleanRaw !== cleanActual && cleanRaw !== cleanWhat) {
    formatted += `\n\n--- Technical Details ---\n${cleanRaw}`;
  }

  return formatted;
}

/**
 * Formats a structured plain-English bug description + clear fix steps from a known_bugs.md item.
 */
function humanizeKnownBug({ title = '', description = '', section = 'General', area = '' } = {}) {
  const cleanArea = softenTechnicalJargon(area || section || 'Application');
  const cleanTitle = softenTechnicalJargon(title)
    .replace(/`/g, '')
    .replace(/\s+[—–-]\s+/g, ' — ');
  const cleanDesc = softenTechnicalJargon(description).replace(/`/g, '');
  const lower = `${cleanTitle} ${cleanDesc}`.toLowerCase();

  let expected = 'The form should validate user input properly and show clear feedback.';
  let action = `Open ${cleanArea}, reproduce the issue, update the validation or UI logic, and move this bug to Ready for Retest.`;

  if (/silent empty-form|no on-screen error/i.test(lower)) {
    expected = 'Clicking SAVE on an empty form should show a clear error message next to each required field (or a pop-up alert) telling the user what to fill in.';
    action = `Add clear inline validation messages (and/or a toast alert) when SAVE is clicked with empty required fields across ${cleanArea}.`;
  } else if (/negative|zero/i.test(lower)) {
    expected = 'Numeric amount and quantity fields should reject negative numbers (and invalid zero values where not allowed) with a clear validation message.';
    action = `Update the numeric input validation on ${cleanArea} to block negative values on input and on save.`;
  } else if (/non-numeric/i.test(lower)) {
    expected = 'This numeric field should only accept numbers and reject letters or special characters.';
    action = `Restrict the field on ${cleanArea} to numeric input only and reject non-numeric characters before saving.`;
  } else if (/placeholder typo|typo/i.test(lower)) {
    expected = 'Field placeholder text should be spelled correctly ("Enter Internal Banking URL").';
    action = `Fix the spelling typo in the placeholder text on ${cleanArea}.`;
  } else if (/wrong column header|column header/i.test(lower)) {
    expected = 'The Pending Invoice table header on Credit Note Add should read "Sales Invoice Date" or "Invoice Date".';
    action = `Rename the column header from "Purchase Invoice Date" to "Invoice Date" on ${cleanArea}.`;
  } else if (/missing.*delete|only exposes.*view/i.test(lower)) {
    expected = 'Users should have a Delete option in the row action menu on Debit Note List (consistent with Credit Note List).';
    action = 'Add the Delete action (with confirmation dialog) to the Debit Note List row menu.';
  } else if (/editable instead of read-only/i.test(lower)) {
    expected = 'Parent Account ID and Parent Acode should be read-only on Account Edit so users cannot accidentally overwrite system IDs.';
    action = 'Make Parent Account ID and Parent Acode read-only (disabled) with clear labels on Account Edit.';
  } else if (/missing field labels|missing proper field labels/i.test(lower)) {
    expected = 'Every dropdown field should have a proper visible and accessible label.';
    action = `Add proper field labels to the dropdown menus on ${cleanArea} so users and assistive tools can clearly identify each dropdown.`;
  } else if (/resets to|choose an account/i.test(lower)) {
    expected = 'Once a user selects a Paid Through account, it should stay selected when saving the expense without requiring the user to re-select Currency.';
    action = 'Fix the Expense Add form state so selecting Paid Through does not reset when Currency stays on its default (INR).';
  } else if (/raw system text|operation-successful/i.test(lower)) {
    expected = 'Saving a Debit Note or Credit Note should show a friendly confirmation message (e.g. "Saved successfully") instead of "operation-successful".';
    action = 'Map the success toast message to a human-readable confirmation string on Debit Note Add and Credit Note Add.';
  } else if (/non-bank entries/i.test(lower)) {
    expected = 'From Account and To Account dropdowns on Internal Bank Transfer should list only bank accounts, not payment methods like Net Banking or Cheque.';
    action = 'Filter the From/To Account dropdown query on Internal Bank Add to include bank accounts only.';
  } else if (/enabled "select" option/i.test(lower)) {
    expected = 'Tax Preference should not have a selectable placeholder "Select" option alongside real tax choices.';
    action = 'Remove the duplicate enabled "Select" option from the Tax Preference dropdown on Products Add.';
  } else if (/not marked as required|missing required|not validate/i.test(lower)) {
    expected = 'All mandatory fields (marked with *) should be validated when clicking SAVE.';
    action = `Add required-field validation for the highlighted fields on ${cleanArea} so incomplete forms cannot be submitted.`;
  }

  const preconditions = `User is signed in and navigates to ${cleanArea}.`;
  const testSteps = `1. Open ${cleanArea}.\n2. Reproduce the scenario described ("${cleanTitle}").\n3. Observe the screen behavior and compare with the Expected Result.`;

  return {
    title: cleanTitle,
    whereItHappens: cleanArea,
    whatHappened: cleanDesc,
    actualResult: cleanDesc,
    whatIsExpected: expected,
    whatToDo: action,
    preconditions,
    testSteps,
    formattedDescription: `Where: ${cleanArea}\nWhat is happening: ${cleanDesc}`,
    formattedReproSteps: `Expected: ${expected}\nWhat to do: ${action}`,
  };
}

module.exports = {
  cleanTestTitleToExpected,
  formatPlainEnglishBugDescription,
  humanizeKnownBug,
  humanizePlaywrightFailure,
  sanitizeForBeginner,
  softenTechnicalJargon,
  stripAnsi,
};
