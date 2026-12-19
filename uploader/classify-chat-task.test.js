'use strict';

const assert = require('node:assert/strict');
const {
  buildChatMessageUrl,
  classifyChatMessage,
  isDirectUserMention,
} = require('./classify-chat-task');

const SELF = 'users/1122334455';
const OTHER = 'users/9988776655';
const HINTS = {
  lbscs: 'lbscs-beta-2',
  'site manager': 'site-manager',
};

function makeDirectMentionMsg(text, overrides = {}) {
  const mentionText = '@Varshini';
  const fullText = `${mentionText} ${text}`;
  return {
    name: 'spaces/AAAA1111/messages/MSG-1',
    sender: { name: OTHER, displayName: 'Dev Lead' },
    text: fullText,
    annotations: [
      {
        type: 'USER_MENTION',
        startIndex: 0,
        length: mentionText.length,
        userMention: {
          type: 'MENTION',
          user: { name: SELF, displayName: 'Varshini' },
        },
      },
    ],
    ...overrides,
  };
}

const tests = [
  [
    'Captures direct @mention with explicit QC retest request and maps project from Space name',
    () => {
      const msg = makeDirectMentionMsg(
        'please retest the Purchase Order GST calculation fix on beta before EOD.'
      );
      const res = classifyChatMessage(msg, {
        selfUserName: SELF,
        spaceName: 'LBSCS QA & Dev',
        projectHints: HINTS,
      });
      assert.equal(res.isTask, true);
      assert.equal(res.projectSlugHint, 'lbscs-beta-2');
      assert.match(res.suggestedTitle, /^Retest the Purchase Order GST calculation fix on beta before EOD\.$/);
      assert.match(res.reason, /direct request/i);
    },
  ],
  [
    'Captures direct @mention with action verb even without "please"',
    () => {
      const msg = makeDirectMentionMsg(
        'verify the Site Manager booking modal validation on staging today.'
      );
      const res = classifyChatMessage(msg, {
        selfUserName: SELF,
        spaceName: 'QA Daily',
        projectHints: HINTS,
      });
      assert.equal(res.isTask, true);
      assert.equal(res.projectSlugHint, 'site-manager');
      assert.match(res.suggestedTitle, /^Verify the Site Manager booking modal validation on staging today\.$/);
    },
  ],
  [
    'Rejects @all announcements even when they contain task verbs',
    () => {
      const msg = {
        name: 'spaces/AAAA1111/messages/MSG-2',
        sender: { name: OTHER },
        text: '@all please verify the staging environment after 5pm deploy today.',
        annotations: [
          {
            type: 'USER_MENTION',
            startIndex: 0,
            length: 4,
            userMention: {
              type: 'MENTION_ALL',
              user: { name: 'users/all' },
            },
          },
        ],
      };
      assert.equal(isDirectUserMention(msg, SELF), false);
      const res = classifyChatMessage(msg, { selfUserName: SELF, projectHints: HINTS });
      assert.equal(res.isTask, false);
    },
  ],
  [
    'Rejects self-authored messages',
    () => {
      const msg = makeDirectMentionMsg('please check the inventory report tomorrow', {
        sender: { name: SELF, displayName: 'Varshini' },
      });
      assert.equal(isDirectUserMention(msg, SELF), false);
      const res = classifyChatMessage(msg, { selfUserName: SELF });
      assert.equal(res.isTask, false);
    },
  ],
  [
    'Rejects casual banter and short acknowledgments',
    () => {
      const thanks = makeDirectMentionMsg('thanks so much!');
      const shortOk = makeDirectMentionMsg('sounds good');
      const gm = makeDirectMentionMsg('good morning!!');
      assert.equal(classifyChatMessage(thanks, { selfUserName: SELF }).isTask, false);
      assert.equal(classifyChatMessage(shortOk, { selfUserName: SELF }).isTask, false);
      assert.equal(classifyChatMessage(gm, { selfUserName: SELF }).isTask, false);
    },
  ],
  [
    'Rejects pure FYI updates without explicit assignment',
    () => {
      const fyi1 = makeDirectMentionMsg('FYI the staging server was restarted.');
      const fyi2 = makeDirectMentionMsg('Heads up — we deployed build 2.0.4, no action needed.');
      assert.equal(classifyChatMessage(fyi1, { selfUserName: SELF }).isTask, false);
      assert.equal(classifyChatMessage(fyi2, { selfUserName: SELF }).isTask, false);
    },
  ],
  [
    'Captures FYI message when it ALSO contains an explicit request + action verb',
    () => {
      const fyiWithAsk = makeDirectMentionMsg(
        'FYI build 2.0.5 is live — can you please verify the login bug fix?'
      );
      const res = classifyChatMessage(fyiWithAsk, { selfUserName: SELF });
      assert.equal(res.isTask, true);
    },
  ],
  [
    'Rejects social questions that are not tasks',
    () => {
      const social = makeDirectMentionMsg('are you free for a quick coffee?');
      assert.equal(classifyChatMessage(social, { selfUserName: SELF }).isTask, false);
    },
  ],
  [
    'Strips conversational greeting and truncates very long titles cleanly',
    () => {
      const longBody = `Hey, could you please investigate why ${'the batch inventory export fails '.repeat(6)} on staging?`;
      const msg = makeDirectMentionMsg(longBody);
      const res = classifyChatMessage(msg, { selfUserName: SELF });
      assert.equal(res.isTask, true);
      assert.ok(res.suggestedTitle.length <= 140);
      assert.ok(res.suggestedTitle.endsWith('…'));
      assert.ok(!/^Hey/i.test(res.suggestedTitle));
    },
  ],
  [
    'Captures direct @mention with QC, Feedback, Plan, or Review keywords',
    () => {
      const qcMsg = makeDirectMentionMsg('QC for the new invoice screen');
      const feedbackMsg = makeDirectMentionMsg('feedback on the checkout flow');
      const planMsg = makeDirectMentionMsg('plan for the upcoming release cycle');
      const reviewMsg = makeDirectMentionMsg('review the latest PR changes');

      for (const msg of [qcMsg, feedbackMsg, planMsg, reviewMsg]) {
        const res = classifyChatMessage(msg, { selfUserName: SELF });
        assert.equal(res.isTask, true, `Expected task match for: ${msg.text}`);
      }
    },
  ],
  [
    'Builds clean Google Chat thread deep link',
    () => {
      assert.equal(
        buildChatMessageUrl('spaces/AAAA1234', 'spaces/AAAA1234/threads/TTTT9999'),
        'https://chat.google.com/room/AAAA1234/TTTT9999'
      );
      assert.equal(
        buildChatMessageUrl('spaces/AAAA1234', ''),
        'https://chat.google.com/room/AAAA1234'
      );
    },
  ],
];

let passed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log(`\n${passed}/${tests.length} chat classifier tests passed.`);
