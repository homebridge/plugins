export interface DetailedFailure {
  message: string
  // Not there when the plugin had no settings
  config?: any
  scenario?: string
  isRuntimeFailure?: boolean
  isNetworkResilienceTest?: boolean
  hasWrongSettings?: boolean
}

/** What the author sees about a crash, in Markdown. */
export function describeRuntimeFailure(failure: DetailedFailure): string {
  let comment = ''
  if (failure.isNetworkResilienceTest) {
    // Special handling for network resilience test failures
    comment += '- ⚠️ Plugin crashes when there is no network and no internet:\n\n'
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
      comment += failure.hasWrongSettings
        ? '- ⚠️ Plugin crashes when a setting is wrong. These have mistakes on purpose, such as an address that is not one, or a port that does not exist:\n\n'
        : '- ⚠️ Plugin crashes when started with the following configuration:\n\n'
      comment += '    ```json\n'
      const jsonLines = JSON.stringify(failure.config, null, 2).split('\n')
      comment += jsonLines.map(line => `    ${line}`).join('\n')
      comment += '\n    ```\n\n'
    } else {
      comment += '- ⚠️ Homebridge does not start when the plugin is installed and has no settings:\n\n'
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
