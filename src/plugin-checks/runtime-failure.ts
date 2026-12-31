export interface DetailedFailure {
  message: string
  // Not there when the plugin had no settings
  config?: any
  scenario?: string
  isRuntimeFailure?: boolean
  isNetworkResilienceTest?: boolean
  // Each mistake that stopped Homebridge. More than one setting when it only stops with these together
  wrongSettings?: Array<{ settings: Array<{ setting: string, value: string | number, why: string }>, error: string }>
}

/** The author chose the name of a setting, so it must not end the code around it. */
const code = (text: unknown) => `\`${String(text).replaceAll('`', '\'')}\``
const indent = (text: string, spaces: number) => text.split('\n').map(line => `${' '.repeat(spaces)}${line}`).join('\n')

function describeWrongSettings({ wrongSettings = [], config }: DetailedFailure): string {
  const stops = wrongSettings.map(({ settings, error }) => {
    const what = settings.map(x => `${code(x.setting)} is ${code(x.value)}`).join(', and ')
    const why = [
      ...new Set(settings.map(x => x.why)),
    ].join(' ')
    return `    - When ${what}. ${why}\n\n${indent(`\`\`\`\n${error.replaceAll('```', '\'\'\'')}\n\`\`\``, 6)}`
  })
  return [
    '- Homebridge stops when a setting is wrong. People make mistakes when they type, so we tried some of them, one at a time. The limits in `config.schema.json` allow them:',
    ...stops,
    '    Then all other plugins stop too, and Homebridge starts again and again. Please change this:',
    `    - Check the setting before you use it. If it is wrong, write an error to the log and do not use it. Homebridge has to keep running.\n    - You can also let the settings screen refuse it, such as with ${code('"maximum": 65535')} for a port in ${code('config.schema.json')}.`,
    `    All other settings were like this:\n\n${indent(`\`\`\`json\n${JSON.stringify(config, null, 2)}\n\`\`\``, 4)}`,
  ].join('\n\n')
}

/** What the author sees about a crash, in Markdown. */
export function describeRuntimeFailure(failure: DetailedFailure): string {
  if (failure.wrongSettings) {
    return describeWrongSettings(failure)
  }
  let comment = ''
  if (failure.isNetworkResilienceTest) {
    // Special handling for network resilience test failures
    comment += '- Plugin crashes when there is no network and no internet:\n\n'
    comment += '    **Test scenario:** Homebridge starts before the network is ready, such as after a power cut. There is no router and no internet yet\n\n'
    comment += '    **Configuration used:**\n'
    comment += '    ```json\n'
    const jsonLines = JSON.stringify(failure.config, null, 2).split('\n')
    comment += jsonLines.map(line => `    ${line}`).join('\n')
    comment += '\n    ```\n\n'
    comment += '    **Error:**\n    ```\n'
    // Extract just the error part after " - "
    const errorPart = failure.message.split(' - ').slice(1).join(' - ')
    // Ensure all lines are properly indented for markdown
    const indentedError = errorPart.split('\n').map(line => `    ${line}`).join('\n')
    comment += indentedError
    comment += '\n    ```\n\n'
    comment += '    The plugin should:\n'
    comment += '     - Implement proper error handling for all connections\n'
    comment += '     - Use try-catch blocks or .catch() handlers for promises\n'
    comment += '     - Provide fallback behavior when external services are unavailable\n'
    comment += '     - Log errors appropriately without crashing Homebridge\n'
    comment += '     - Consider implementing retry logic with exponential backoff\n\n'
  } else {
    // Standard configuration issue handling
    if (failure.config) {
      comment += '- Plugin crashes when started with the following configuration:\n\n'
      comment += '    ```json\n'
      const jsonLines = JSON.stringify(failure.config, null, 2).split('\n')
      comment += jsonLines.map(line => `    ${line}`).join('\n')
      comment += '\n    ```\n\n'
    } else {
      comment += '- Homebridge does not start when the plugin is installed and has no settings:\n\n'
    }
    comment += '    **Error:**\n    ```\n'
    // Extract just the error part after " - "
    const errorPart = failure.message.split(' - ').slice(1).join(' - ')
    // Ensure all lines are properly indented for markdown
    const indentedError = errorPart.split('\n').map(line => `    ${line}`).join('\n')
    comment += indentedError
    comment += '\n    ```\n\n'
    comment += '    This needs to be fixed so that the plugin does not send Homebridge into a crash-restart loop. The plugin could:\n'
    comment += '    - Handle missing required configuration gracefully with proper error messages\n'
    comment += '    - Provide sensible defaults for missing values\n'
    comment += '    - Validate configuration during startup and log helpful warnings\n\n'
  }
  return comment
}
