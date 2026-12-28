/**
 * The steps of the "Get Certified" workflows that talk to GitHub. `actions/github-script` runs them.
 *
 * All that a person has to do is add a label:
 *
 *   plugin-approved  Puts the plugin on the list, with the result of the latest check
 *   plugin-on-hold   Stops the plugin. Removing the label ends that
 *   request-check    Moves an old verification request to these checks
 *
 * The result of a check is kept in the comment that shows it, so an approval is always about what the comment says.
 */

import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { badgeMarkdown } from './badges.js'
import { readRecords, readReport } from './plugin-records.js'
import { checkRequester, getPluginName, getSection, PLUGIN_NAME, RequestError } from './request-form.js'

const MARKER = '<!-- plugin-check '
const MAX_COMMENT = 60_000
const MAX_FORK_NOTE = 140
const MOVED = 'Homebridge now checks plugins automatically, in place of the old verification. This request has moved to the new checks.'
const DEFAULT_REASON = 'The Homebridge team is looking at a problem with this plugin.'

const LABELS = {
  request: 'request-check',
  oldRequest: 'request-verification',
  approved: 'plugin-approved',
  hold: 'plugin-on-hold',
  review: 'awaiting-final-review',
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

function badges(plugin) {
  return `You can add one of these badges to your README. It always shows the result of the newest version, so you only add it once:\n\n${badgeMarkdown(plugin).map(x => `${x}\n\n\`\`\`\n${x}\n\`\`\``).join('\n\n')}`
}

/** The comment with the result. The text can hold output of the plugin, so what is kept always goes before it. */
export function buildComment(report, text, { listed, fork = {} }) {
  const findings = list => list.map(({ check, where }) => ({
    check,
    ...(where && { where }),
  }))
  const kept = Buffer.from(JSON.stringify({
    plugin: report.plugin,
    version: report.version,
    date: report.date,
    result: report.result,
    mustFix: findings(report.mustFix),
    needsPerson: findings(report.needsPerson),
    warnings: findings(report.warnings),
    ...fork,
  })).toString('base64')
  const next = {
    'passed': listed
      ? `This version is now certified. You do not need to do anything.\n\n<details>\n<summary>Show it in your README with a badge</summary>\n\n${badges(report.plugin)}\n\n</details>`
      : 'Someone from the team will have a look at the plugin and then add it. You do not need to do anything.',
    'needs-person': 'Someone from the team will look at the points above. You do not need to do anything.',
    'failed': 'When this is fixed and the new version is on npm, comment `/check` on a line by itself to check it again.',
    'unfinished': 'Comment `/check` on a line by itself to try again.',
  }[report.result]
  const start = `${MARKER}${kept} -->\n## \`${report.plugin}\`\n\n`
  const end = `\n\n---\n\n${next}`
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

/** Decides if the checks have to run for a new issue or comment, and for which plugin. */
export async function start({ github, context, core }) {
  core.setOutput('run', 'false')
  const { issue, comment } = context.payload
  if (issue.pull_request || !labelsOf(context).includes(LABELS.request)) {
    return
  }
  if (comment && (comment.user.type === 'Bot' || !/^[\t ]*\/check[\t ]*$/m.test(comment.body.replace(/\r/g, '')))) {
    return
  }

  const target = issueOf(context)
  const moved = context.payload.action === 'labeled'
  if (moved) {
    // Without the old label, `/check` no longer starts the old checks
    await removeLabel(github, target, LABELS.oldRequest)
  }
  try {
    const plugin = getPluginName(issue.body ?? '')
    process.env.ISSUE_AUTHOR = issue.user.login
    process.env.AUTHOR_IS_MAINTAINER = String(await canWrite(github, context.repo, issue.user.login))
    await checkRequester(plugin)
    if (comment) {
      await github.rest.reactions.createForIssueComment({ ...context.repo, comment_id: comment.id, content: 'eyes' })
    }
    // An approval must wait for the new result
    await removeLabel(github, target, LABELS.review)
    if (moved) {
      await github.rest.issues.createComment({ ...target, body: `${MOVED} They are running now, and you do not need to do anything.` })
    }
    core.setOutput('plugin', plugin)
    core.setOutput('run', 'true')
  } catch (e) {
    if (!(e instanceof RequestError)) {
      throw e
    }
    if (moved) {
      await removeLabel(github, target, LABELS.review)
    }
    await github.rest.issues.createComment({
      ...target,
      body: `${moved
        ? `${MOVED}\n\n`
        : ''}The checks did not start:\n\n> ${e.message}\n\nWhen this is fixed, comment \`/check\` on a line by itself.`,
    })
    await github.rest.issues.addLabels({
      ...target,
      labels: [LABELS.changes],
    })
  }
}

async function postResult(github, issue, report, text, options) {
  await github.rest.issues.createComment({
    ...issue,
    body: buildComment(report, text, options),
  })
  const asks = report.result === 'needs-person' || (report.result === 'passed' && !options.listed)
  if (report.result === 'unfinished') {
    return
  }
  await removeLabel(github, issue, LABELS.pending)
  await removeLabel(github, issue, asks || report.result === 'passed'
    ? LABELS.changes
    : LABELS.review)
  if (asks || report.result === 'failed') {
    await github.rest.issues.addLabels({
      ...issue,
      labels: [
        asks
          ? LABELS.review
          : LABELS.changes,
      ],
    })
  }
  if (asks) {
    // A plugin on the list has a closed request. Open it, so the team sees that it needs them
    await github.rest.issues.update({ ...issue, state: 'open' })
  }
}

/** Shows the result of the checks on the request. `folder` holds what the checks saved. */
export async function report({ github, context }, folder, plugin) {
  const issue = issueOf(context)
  let result
  try {
    result = readReport(JSON.parse(fs.readFileSync(path.join(folder, 'levels.json'), 'utf8')))
  } catch {}
  if (result?.plugin !== plugin) {
    await github.rest.issues.createComment({
      ...issue,
      body: 'The checks did not finish. This is not a problem with the plugin.\n\nComment `/check` on a line by itself to try again.',
    })
    return
  }
  await postResult(github, issue, result, fs.readFileSync(path.join(folder, 'report.md'), 'utf8'), {
    listed: Object.hasOwn(readRecords(), plugin),
    fork: readFork(context.payload.issue.body),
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
      await postResult(github, { ...context.repo, issue_number: issue }, saved, text, { listed: true })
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
    core.setOutput('plugin', findReport(comments)?.plugin ?? getPluginName(context.payload.issue.body ?? ''))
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
      body: `This could not be saved:\n\n> ${result?.error ?? 'The workflow stopped too early; see its log.'}`,
    })
    if (context.payload.action === 'labeled') {
      await removeLabel(github, issue, label.name)
    }
    return
  }

  const { plugin, version, reason } = result
  const body = {
    approve: result.added
      ? `\`${plugin}\` is now **Certified by Homebridge**, thank you! The Homebridge UI shows this within a day, from v5.31.1.\n\nEach new stable version is checked automatically. You only hear from us here when something needs your attention.\n\n${badges(plugin)}`
      : `Version ${version} of \`${plugin}\` is approved. The Homebridge UI shows this within a day, from v5.31.1.`,
    hold: `\`${plugin}\` is on hold. Homebridge users see this reason:\n\n> ${reason}`,
    unhold: `\`${plugin}\` is no longer on hold.`,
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
