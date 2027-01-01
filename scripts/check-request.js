/**
 * The steps of the "Get Certified" workflows that talk to GitHub. `actions/github-script` runs them.
 *
 * All that a person has to do is add a label:
 *
 *   certified-approved  Certifies the plugin, with the result of the latest check
 *   plugin-on-hold      Stops the plugin. Removing the label ends that
 *   request-certified   Moves an old verification request to these checks. `/check` on that request does the same
 *
 * The result of a check is kept in the comment that shows it, so an approval is always about what the comment says.
 */

import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { badgeMarkdown, SHIELDS } from './badges.js'
import { readProgram, readReport } from './plugin-records.js'
import { checkRequester, getNewestName, getPluginName, getSection, PLUGIN_NAME, RequestError } from './request-form.js'

const MARKER = '<!-- plugin-check '
const MAX_COMMENT = 60_000
const MAX_FORK_NOTE = 140
const REPO = 'https://github.com/homebridge/plugins'
const AGAIN = 'comment `/check` on a line by itself'
const DOCS = 'https://developers.homebridge.io/#/certification'
const MOVED = `Homebridge now [checks plugins automatically](${REPO}/wiki/Certified-by-Homebridge#why-we-changed). This replaces the old verification by hand. Your request has moved to the new checks, so you do not need to open a new one.`
const DEFAULT_REASON = 'The Homebridge team is looking at a problem with this plugin.'

const LABELS = {
  request: 'request-certified',
  oldRequest: 'request-verification',
  approved: 'certified-approved',
  hold: 'plugin-on-hold',
  review: 'awaiting-friendly-look',
  changes: 'awaiting-changes',
  pending: 'pending',
}

/** What the author says about the plugin that theirs is based on. Users see this. */
export function readFork(body) {
  const answer = heading => getSection(body ?? '', heading).replace(/^_No response_$/i, '').replace(/\s+/g, ' ').trim()
  const forkOf = answer('Based On Another Plugin').replace(/`/g, '').toLowerCase()
  const note = answer('What Is Different')
  return PLUGIN_NAME.test(forkOf)
    ? {
        forkOf,
        ...(note && {
          forkNote: note.length > MAX_FORK_NOTE
            ? `${note.slice(0, MAX_FORK_NOTE - 1).trimEnd()}…`
            : note,
        }),
      }
    : {}
}

/** The name in the request, when the plugin has moved to another name since. */
function readOldName(body, plugin) {
  try {
    const name = getPluginName(body ?? '')
    return name !== plugin && getNewestName(name) === plugin
      ? name
      : undefined
  } catch {
    // The text of the request was changed during the checks
  }
}

function badges(plugin) {
  return `<details>\n<summary>Show it in your README with a badge</summary>\n\nYou can use the badge now, and you only add it once. It is orange while something is still open, and turns green by itself when all is done. There are three styles:\n\n${badgeMarkdown(plugin).map(x => `${x}\n\n\`\`\`\n${x}\n\`\`\``).join('\n\n')}\n\n</details>`
}

/** For a plugin that is done with the checks, but whose code was not read yet: they are only the first half. */
const STEPS = `**The plugin is not certified yet. This was step 1 of 2.**\n\n- ${SHIELDS.fine} Step 1: the automatic checks\n- ${SHIELDS.open} Step 2: [a friendly look at your code](${DOCS}/get-certified#a-friendly-look-at-your-code). We read this version, and then answer here. We certify the plugin, or tell you what we would like to see changed first.`

/** If reading the code of this version found a problem, so the developer has to do something. On hold, the team does. */
function hasCodeProblem(entry, version) {
  return !entry?.hold && !!version && entry?.codeProblem?.version === version
}

/** What happens now, and who has to do something. `entry` is what was saved about the plugin. */
function nextStep(report, { entry, saved = true }) {
  const { plugin, result, version } = report
  const isRead = !!entry?.codeRead && !entry.codeProblem
  if (result === 'failed') {
    return `**What to do now**\n\n1. Fix the points under "Must be fixed". A certified plugin has none of these.\n2. Did you change the plugin? Publish it to npm as a normal version, not as a beta. Some points only need a change on GitHub, and no new version.\n3. Then ${AGAIN}, to check it again.${isRead
      ? `\n\nNew versions are also checked automatically, but that can take some hours.\n\nDid this version pass before? Then a rule can be new. The [program updates](${REPO}/wiki/Certified-Program-Updates) say what changed.`
      : `\n\nThis is step 1 of 2. When the checks pass, step 2 is [a friendly look at your code](${DOCS}/get-certified#a-friendly-look-at-your-code). After that, the plugin can be certified.`}\n\nDo you have a question, or is a result wrong? Write it here.\n\n${badges(plugin)}`
  }
  if (result === 'unfinished') {
    return `To try again, ${AGAIN}. Does it happen again? Then tell us here.`
  }
  if (!saved) {
    return `This version passed the checks, but the result could not be saved. This is not a problem with the plugin. To try again, ${AGAIN}.`
  }
  if (entry?.hold) {
    return `This version passed the checks, but the plugin is still on hold:\n\n> ${entry.hold.reason}\n\nSomeone from the Homebridge team will look if the hold can end. You do not need to do anything.`
  }
  if (hasCodeProblem(entry, version)) {
    return `This version passed the automatic checks, but it is **not certified yet**. When we read its code, we found something that has to change first.\n\nIs it not explained on this page yet? Then ask here, and we tell you.\n\nWhen it is solved, publish a new version to npm, and ${AGAIN}.`
  }
  if (result === 'needs-person') {
    return isRead
      ? 'Someone from the Homebridge team will look at the points above, and then answer here. You do not need to do anything.'
      : `${STEPS}\n\nIn step 2, we also look at the points above. You do not need to do anything now.\n\n${badges(plugin)}`
  }
  return isRead
    ? `This version is certified, so this request is done. You do not need to do anything.\n\n${badges(plugin)}`
    : `${STEPS}\n\nYou do not need to do anything now.\n\n${badges(plugin)}`
}

/** The comment with the result. The text can hold output of the plugin, so what is kept always goes before it. */
export function buildComment(report, text, { fork = {}, ...options }) {
  const findings = list => list.map(({ check, where }) => ({
    check,
    ...(where && { where }),
  }))
  const kept = Buffer.from(JSON.stringify({
    plugin: report.plugin,
    version: report.version,
    // Else a plugin that is certified from this comment is tested again
    checks: report.checks,
    date: report.date,
    result: report.result,
    mustFix: findings(report.mustFix),
    needsPerson: findings(report.needsPerson),
    // Only for the review of the code. A hint never changes the result
    ...(report.hints?.length && {
      hints: findings(report.hints),
    }),
    ...fork,
  })).toString('base64')
  // Only what was saved can say that the plugin is certified
  const isCertified = options.saved !== false && options.entry?.open.length === 0
  const start = `${MARKER}${kept} -->\n## ${isCertified
    ? SHIELDS.certified
    : SHIELDS.awaiting} \`${report.plugin}\`\n\n${options.oldName
    ? `The name in this request is \`${options.oldName}\`. That plugin has moved, so we checked it under its new name. You do not need to change the request.\n\n`
    : ''}`
  const end = `\n\n---\n\n${nextStep(report, options)}`
  const room = MAX_COMMENT - start.length - end.length
  if (room < 0) {
    throw new RequestError('The result is too long for a comment.')
  }
  return `${start}${text.length > room
    ? `${text.slice(0, room)}\n\n(The rest was too long.)`
    : text}${end}`
}

/** The result in the latest comment of a check. Only a comment that starts with it counts. */
export function findReport(comments) {
  const comment = comments.findLast(x => x.user?.login === 'github-actions[bot]' && x.body.startsWith(MARKER))
  const kept = comment?.body.slice(MARKER.length).match(/^([\w+/=]+) -->/)?.[1]
  if (!kept) {
    return null
  }
  const report = readReport(JSON.parse(Buffer.from(kept, 'base64').toString()))
  // Written by `readFork`, but it ends up in a public file
  if (report.forkOf !== undefined && !PLUGIN_NAME.test(report.forkOf)) {
    throw new RequestError('The result of the checks could not be read.')
  }
  return report
}

/** Why a plugin is on hold: what the person wrote after "Reason:", in their latest comment that has it. */
export function findReason(comments, who) {
  return comments
    .filter(x => x.user?.login === who)
    .map(x => x.body.match(/^\s*reason:([^\n]+)/im)?.[1].trim())
    .findLast(Boolean) ?? DEFAULT_REASON
}

const issueOf = context => ({ ...context.repo, issue_number: context.issue.number })
const labelsOf = context => (context.payload.issue?.labels ?? []).map(x => x.name)

async function removeLabel(github, issue, name) {
  try {
    await github.rest.issues.removeLabel({ ...issue, name })
  } catch (e) {
    // It is already gone
    if (e.status !== 404) {
      throw e
    }
  }
}

async function canWrite(github, repo, username) {
  try {
    const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...repo, username })
    return [
      'admin',
      'maintain',
      'write',
    ].includes(data.permission)
  } catch {
    return false
  }
}

/** What a comment asks for. An answer by email repeats our own text after `>`, so that does not count. */
export function readCommand(body) {
  const text = body.replace(/\r/g, '').split('\n').filter(x => !x.trimStart().startsWith('>')).join('\n')
  if (/^[\t ]*(`?)\/check\1[\t ]*$/m.test(text)) {
    return 'check'
  }
  return /(?:^|[\s"'(`])\/check(?![\w/-])/.test(text)
    ? 'unclear'
    : null
}

/** Does a comment ask for a new check? When the author of the request wrote it in a longer line, this tells them how to. */
export async function wantsCheck({ github, context }) {
  const { issue, comment } = context.payload
  const command = comment.user.type === 'Bot'
    ? null
    : readCommand(comment.body)
  if (command === 'unclear' && comment.user.login === issue.user.login) {
    await github.rest.issues.createComment({
      ...issueOf(context),
      body: 'Do you want to run the check again? It has **not** started, as `/check` was in a longer line.\n\nPlease add a new comment with only `/check`.',
    })
  }
  return command === 'check'
}

/** Decides if the checks have to run for a new issue or comment, and for which plugin. */
export async function start({ github, context, core }) {
  core.setOutput('run', 'false')
  const { issue, comment } = context.payload
  const labels = labelsOf(context)
  // Someone from the team added the new label to an old request, or someone wrote `/check` on it
  const moved = labels.includes(LABELS.oldRequest)
  if (issue.pull_request || !(labels.includes(LABELS.request) || (moved && comment))) {
    return
  }
  const target = issueOf(context)
  if (comment) {
    if (!await wantsCheck({ github, context })) {
      return
    }
  }

  if (moved) {
    if (!labels.includes(LABELS.request)) {
      await github.rest.issues.addLabels({
        ...target,
        labels: [LABELS.request],
      })
    }
    await removeLabel(github, target, LABELS.oldRequest)
  }
  try {
    const plugin = getNewestName(getPluginName(issue.body ?? ''))
    process.env.ISSUE_AUTHOR = issue.user.login
    // With `/check`, the team can also start the checks for someone who could not be confirmed as the developer
    process.env.AUTHOR_IS_MAINTAINER = String(await canWrite(github, context.repo, issue.user.login)
      || (!!comment && await canWrite(github, context.repo, comment.user.login)))
    await checkRequester(plugin)
    // The plugin left the program when this request was closed. With `/check`, it applies again
    if (comment && issue.state === 'closed' && !Object.hasOwn(readProgram(), plugin)) {
      if (comment.user.login !== issue.user.login && !await canWrite(github, context.repo, comment.user.login)) {
        return
      }
      await github.rest.issues.update({ ...target, state: 'open' })
    }
    if (comment) {
      await github.rest.reactions.createForIssueComment({ ...context.repo, comment_id: comment.id, content: 'eyes' })
    }
    // An approval must wait for the new result
    await removeLabel(github, target, LABELS.review)
    await removeLabel(github, target, LABELS.changes)
    await github.rest.issues.addLabels({
      ...target,
      labels: [LABELS.pending],
    })
    if (moved) {
      await github.rest.issues.createComment({ ...target, body: `${MOVED}\n\nThe checks are running now. The result comes here after a few minutes.` })
    }
    core.setOutput('plugin', plugin)
    core.setOutput('run', 'true')
  } catch (e) {
    if (!(e instanceof RequestError)) {
      throw e
    }
    await removeLabel(github, target, LABELS.review)
    await removeLabel(github, target, LABELS.pending)
    await github.rest.issues.createComment({
      ...target,
      body: `${moved
        ? `${MOVED}\n\n`
        : ''}The checks did not start:\n\n> ${e.message}\n\nIs something in the request not right? Edit the text at the top of this page. Then ${AGAIN}.`,
    })
    await github.rest.issues.addLabels({
      ...target,
      labels: [
        e.tryLater
          ? LABELS.pending
          : LABELS.changes,
      ],
    })
  }
}

async function postResult(github, issue, report, text, options) {
  await github.rest.issues.createComment({
    ...issue,
    body: buildComment(report, text, options),
  })
  const isSaved = options.saved !== false
  const failed = report.result === 'failed'
  const toFix = !failed && isSaved && hasCodeProblem(options.entry, report.version)
  const change = failed || toFix
  // Only what was saved can say that the plugin is certified
  const asks = !change && isSaved && !(options.entry?.open.length === 0)
  if (report.result === 'unfinished' || (!failed && !isSaved)) {
    // `pending` stays, so the team can see that there is no result, or that it was not saved
    return
  }
  await removeLabel(github, issue, LABELS.pending)
  await removeLabel(github, issue, change
    ? LABELS.review
    : LABELS.changes)
  if (asks || change) {
    await github.rest.issues.addLabels({
      ...issue,
      labels: [
        asks
          ? LABELS.review
          : LABELS.changes,
      ],
    })
  }
  if (asks || (change && isSaved)) {
    // The request of a plugin that was certified before is closed. Open it, as something still has to be done
    await github.rest.issues.update({ ...issue, state: 'open' })
  } else if (!change) {
    await github.rest.issues.update({ ...issue, state: 'closed', state_reason: 'completed' })
  }
}

/** Shows the result of the checks on the request. `folder` holds what the checks wrote, `saved` is false when that is not in the program. */
export async function report({ github, context }, folder, plugin, saved) {
  const issue = issueOf(context)
  let result
  try {
    result = readReport(JSON.parse(fs.readFileSync(path.join(folder, 'levels.json'), 'utf8')))
  } catch {}
  if (result?.plugin !== plugin) {
    await github.rest.issues.createComment({
      ...issue,
      body: `The checks did not finish. This is not a problem with the plugin.\n\nTo try again, ${AGAIN}. Does it happen again? Then tell us here.`,
    })
    return
  }
  const entry = readProgram()[plugin]
  const oldName = readOldName(context.payload.issue.body, plugin)
  if (saved && !entry) {
    // The request was closed during the checks, so the plugin left the program. Do not open it again
    await removeLabel(github, issue, LABELS.pending)
    return
  }
  await postResult(github, issue, result, fs.readFileSync(path.join(folder, 'report.md'), 'utf8'), {
    entry,
    saved,
    fork: readFork(context.payload.issue.body),
    ...(oldName && { oldName }),
  })
}

/** Tells authors that a new version of their plugin did not pass. Plugins without a request have nowhere to tell it. */
export async function reportChanges({ github, context, core }, folder, changes) {
  for (const { plugin, issue, file, result } of changes) {
    if (!issue || result === 'passed') {
      continue
    }
    try {
      const saved = readReport(JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')))
      const text = fs.readFileSync(path.join(folder, path.dirname(file), 'report.md'), 'utf8')
      await postResult(github, { ...context.repo, issue_number: issue }, saved, text, {
        entry: readProgram()[plugin],
      })
    } catch (e) {
      // One closed or locked request must not stop the others
      core.warning(`${plugin}: could not comment on #${issue}: ${e.message}`)
    }
  }
}

/** For the two labels: checks the person who used it, and collects what has to be saved. */
export async function authorize({ github, context, core }) {
  core.setOutput('command', '')
  const { label, sender, action } = context.payload
  const issue = issueOf(context)
  const refuse = async (reason) => {
    await github.rest.issues.createComment({ ...issue, body: `Nothing was changed:\n\n> ${reason}` })
    await removeLabel(github, issue, label.name)
  }

  if (!await canWrite(github, context.repo, sender.login)) {
    if (action === 'labeled') {
      await refuse(`Only the team can use the label \`${label.name}\`.`)
    }
    core.setFailed(`${sender.login} cannot write to this repo`)
    return
  }
  const comments = await github.paginate(github.rest.issues.listComments, issue)

  if (label.name === LABELS.hold) {
    // The author can change the text of the request later, so the name that was checked goes first
    core.setOutput('plugin', findReport(comments)?.plugin ?? getNewestName(getPluginName(context.payload.issue.body ?? '')))
    core.setOutput('reason', findReason(comments, sender.login))
    core.setOutput('command', action === 'labeled'
      ? 'hold'
      : 'unhold')
    return
  }
  if (action !== 'labeled') {
    return
  }
  const latest = findReport(comments)
  if (!latest || !labelsOf(context).includes(LABELS.review)) {
    return await refuse(`The latest check has no result that can be approved. The label \`${LABELS.review}\` shows when it has. Comment \`/check\` to check the plugin again.`)
  }
  core.setOutput('plugin', latest.plugin)
  core.setOutput('report', JSON.stringify(latest))
  core.setOutput('command', 'approve')
}

/** Says on the request what was saved. */
export async function confirm({ github, context }, command, result) {
  const issue = issueOf(context)
  const { label } = context.payload
  if (!result?.ok) {
    await github.rest.issues.createComment({
      ...issue,
      body: `This could not be saved:\n\n> ${result?.error ?? 'The workflow stopped too early; see its log.'}${context.payload.action === 'labeled'
        ? `\n\nThe label \`${label.name}\` is gone again. When this is solved, someone from the team can add it once more.`
        : ''}`,
    })
    if (context.payload.action === 'labeled') {
      await removeLabel(github, issue, label.name)
    }
    return
  }

  const { plugin, version, reason } = result
  const body = {
    approve: result.added
      ? `${SHIELDS.certified} \`${plugin}\` is now **Certified by Homebridge**, thank you! The Homebridge UI shows this within a day, from v5.31.1.\n\nEach new stable version is checked automatically. The shield in the Homebridge UI and the badge always show the latest result. Are they orange one day? Then ${AGAIN} here, and you see what has to change.\n\n**What you can do now**\n\n- Ask for your own [icon](${REPO}/issues/new?template=2_icon-request.yml) in the Homebridge UI.\n- Show a [Donate heart](https://github.com/homebridge/homebridge/wiki/Donation-Links) in the Homebridge UI.\n- Ask us to [co-maintain](${REPO}/wiki/Co-maintained-with-Homebridge) the plugin with you.\n- Talk to other developers in \`#plugin-development\` on the [Homebridge Discord](https://discord.gg/A7nCjbz).\n\n${badges(plugin)}`
      : `${SHIELDS.certified} Version ${version} of \`${plugin}\` is now certified. The Homebridge UI shows this within a day, from v5.31.1.`,
    hold: `${SHIELDS.awaiting} \`${plugin}\` is on hold. Homebridge users see this reason:\n\n> ${reason}\n\nIs the problem solved, or do you have a question? Write it here, and someone from the Homebridge team will look.`,
    unhold: `\`${plugin}\` is no longer on hold. The Homebridge UI shows the result of the checks again.`,
  }[command]
  await github.rest.issues.createComment({ ...issue, body })
  if (command === 'approve') {
    for (const name of [
      LABELS.approved,
      LABELS.hold,
      LABELS.review,
      LABELS.changes,
      LABELS.pending,
    ]) {
      await removeLabel(github, issue, name)
    }
    await github.rest.issues.update({ ...issue, state: 'closed', state_reason: 'completed' })
  }
}
