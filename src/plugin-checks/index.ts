/**
 * Saves published checks in `results` and local checks in `preview`. It never writes to GitHub: the workflows do that
 * later, on another computer than the plugin.
 */

/* eslint-disable no-console */
import type { DetailedFailure } from './runtime-failure.js'
import type { Finding } from './workspace/findings.js'

import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import { getInput, setFailed } from '@actions/core'
import fs from 'fs-extra'

import { copyPackage, runStep } from './containers.js'
import { checkFork } from './fork.js'
import { checkGitHubRepo, parseGitHubRepoTarget } from './github-repo.js'
import { acceptFindings, findPasses, formatLevels, fromRunning, parseFindings, sortIntoLevels } from './levels.js'
import { describeRuntimeFailure } from './runtime-failure.js'

const __dirname = import.meta.dirname

interface CheckResults {
  passed: string[]
  failed: string[]
  version: string
  detailedFailures?: DetailedFailure[]
  httpRequests?: Array<{
    url: string
    method: string
    timestamp: string
    scenario: string
  }>
  gitHub?: unknown
  findings?: unknown
  pluginAlias?: unknown
}

class PluginChecks {
  private static readonly DOCKER_IMAGE_NAME = 'check'

  private readonly packagePath = getInput('package-path')
  private readonly folder = resolve(__dirname, this.packagePath ? 'preview' : 'results')
  private pluginName!: string
  private failed: string[] = []
  private version: string = ''
  private detailedFailures: DetailedFailure[] = []
  private httpRequests: NonNullable<CheckResults['httpRequests']> = []
  private findings: Finding[] = []

  async run() {
    await fs.emptyDir(this.folder)
    const temp = this.packagePath
      ? await fs.mkdtemp(resolve(tmpdir(), 'plugin-check-'))
      : undefined
    try {
      const pluginName = getInput('plugin', { required: true }).toLowerCase()
      console.log('**************************')
      console.log(`Running checks for plugin: ${pluginName}.`)
      console.log('**************************')
      this.pluginName = pluginName
      await this.runTests(temp
        ? await copyPackage(this.packagePath, temp)
        : undefined)
    } catch (e) {
      this.failed.push(this.handleError(e))
    } finally {
      if (temp) {
        await fs.remove(temp)
      }
    }

    await this.reportLevels()
  }

  private async reportLevels(): Promise<void> {
    const local = Boolean(this.packagePath)
    const decisions = local
      ? []
      : (await fs.readJson(resolve(__dirname, '../../accepted-findings.json')))[this.pluginName] ?? []
    const report = sortIntoLevels(acceptFindings(this.findings, decisions), local)
    const text = formatLevels(report, this.version, (finding) => {
      const failure = this.detailedFailures?.find(x => x.message === finding.message)
      return failure
        ? describeRuntimeFailure(failure).trimEnd()
        : `- ${finding.message}`
    }, findPasses(this.findings, decisions), local)
    // Such as Docker not working. The report can only say that nothing was checked
    const errors = this.findings.length
      ? []
      : this.failed

    const { number } = await fs.readJson(resolve(__dirname, 'checks-number.json'))
    await fs.writeJson(resolve(this.folder, 'levels.json'), {
      ...(local && { preview: true }),
      checks: number,
      plugin: this.pluginName,
      version: this.version,
      date: new Date().toISOString(),
      ...report,
      errors,
    }, { spaces: 2 })
    const comment = [
      local && '**Local preview only. Published npm and GitHub metadata are excluded. This does not request certification.**',
      text,
      ...errors,
      this.formatHttpRequestsSummary(),
    ].filter(Boolean).join('\n\n')
    // For the workflow that writes on GitHub. It runs later, on another computer than the plugin
    await fs.writeFile(resolve(this.folder, 'report.md'), comment)
    console.log(comment)
    if (local && (report.result === 'unfinished' || report.result === 'failed')) {
      setFailed('Local plugin checks did not pass. See the preview report above.')
    }
    // Only for us: the author has nothing to do for these
    for (const { check, message } of report.skipped) {
      console.log(`Did not apply, ${check}: ${message}`)
    }
  }

  async runTests(archive?: string) {
    // create container
    try {
      execFileSync('docker', [
        'build',
        '-t',
        PluginChecks.DOCKER_IMAGE_NAME,
        '.',
      ], {
        cwd: __dirname,
        stdio: 'inherit',
      })
    } catch (e) {
      this.failed.push(`Failed to create container as ${this.handleError(e)}`)
      return
    }

    const settings = {
      image: PluginChecks.DOCKER_IMAGE_NAME,
      plugin: this.pluginName,
      folder: this.folder,
      archive,
    }

    const [readFile] = await runStep('read', settings)
    const read = await this.readResults(readFile)
    if (!read) {
      return
    }
    this.version = read.version
    this.addResults(read)
    this.findings = parseFindings(read.findings) ?? []

    // Without a version, the plugin could not be downloaded
    for (const file of read.version
      ? await runStep('run', settings)
      : []) {
      const ran = await this.readResults(file)
      if (ran) {
        this.addResults(ran)
        this.detailedFailures.push(...ran.detailedFailures ?? [])
        this.httpRequests.push(...ran.httpRequests ?? [])
        this.findings.push(...fromRunning(parseFindings(ran.findings) ?? []))
      }
    }

    // The GitHub checks need the token, so they run here rather than in
    // the container, where the plugin's code could have read it
    if (!archive && read.gitHub !== undefined) {
      const target = parseGitHubRepoTarget(read.gitHub, this.pluginName)
      if (target) {
        const gitHub = await checkGitHubRepo(target, getInput('token'))
        this.failed.push(...gitHub.failed)
        this.findings.push(...gitHub.findings)
        this.findings.push(...await checkFork({
          name: this.pluginName,
          pluginAlias: String(read.pluginAlias ?? ''),
          author: target.author,
          repo: target.repo,
        }, await fs.readJson(resolve(__dirname, '../../has-scope-plugins.json')), getInput('token')))
      } else {
        this.failed.push('GitHub Repo: could not check the repository as its details were not understood')
      }
    }
  }

  private async readResults(file: string | null): Promise<CheckResults | null> {
    if (!file) {
      this.failed.push('JSON results file not found')
      return null
    }
    const results = await fs.readJson(file)
    if (!this.isValidCheckResults(results)) {
      this.failed.push('Invalid JSON results format')
      return null
    }
    return results
  }

  private addResults(results: CheckResults): void {
    this.failed.push(...results.failed)
  }

  private handleError(e: unknown): string {
    if (e instanceof Error) {
      return e.message
    }
    return String(e)
  }

  private isValidCheckResults(obj: any): obj is CheckResults {
    return obj
      && Array.isArray(obj.passed)
      && Array.isArray(obj.failed)
      && typeof obj.version === 'string'
      && (obj.detailedFailures === undefined || Array.isArray(obj.detailedFailures))
      && (obj.httpRequests === undefined || Array.isArray(obj.httpRequests))
  }

  private formatHttpRequestsSummary(): string {
    if (!this.httpRequests || this.httpRequests.length === 0) {
      return ''
    }

    // Group requests by URL
    const requestsByUrl = new Map<string, { methods: Set<string>, scenarios: Set<string>, count: number }>()

    for (const request of this.httpRequests) {
      const url = request.url
      // Normalize URL - remove any query parameters for grouping
      const urlWithoutQuery = url.split('?')[0]

      if (!requestsByUrl.has(urlWithoutQuery)) {
        requestsByUrl.set(urlWithoutQuery, {
          methods: new Set(),
          scenarios: new Set(),
          count: 0,
        })
      }

      const entry = requestsByUrl.get(urlWithoutQuery)!
      entry.methods.add(request.method)
      entry.scenarios.add(request.scenario)
      entry.count++
    }

    // Format the output
    let summary = '- External HTTP requests detected:\n'

    // Sort URLs for consistent output
    const sortedUrls = [
      ...requestsByUrl.keys(),
    ].toSorted()

    for (const url of sortedUrls) {
      const entry = requestsByUrl.get(url)!
      const methods = [...entry.methods].toSorted().join(', ')
      const scenarios = [...entry.scenarios].toSorted().join(', ')

      summary += `  - 📡 \`${url}\`\n`
      summary += `     Methods: \`${methods}\` | Count: \`${entry.count}\` | Scenarios: ${scenarios}\n`
    }

    return summary
  }
}

// bootstrap and run
(async () => {
  const main = new PluginChecks()
  await main.run()
})()
