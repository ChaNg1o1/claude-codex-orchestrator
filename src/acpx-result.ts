export interface ParsedAcpxPromptOutput {
  stopReason: string | null
  permissionOutcome: string | null
  structuredResult: unknown | null
}

const RESULT_PREFIX = 'CCO_RESULT_JSON:'

export function parseAcpxPromptOutput(stdout: string): ParsedAcpxPromptOutput {
  let stopReason: string | null = null
  let permissionOutcome: string | null = null
  let assistantTranscript = ''

  for (const line of stdout.split(/\r?\n/)) {
    const normalized = line.trim()
    if (!normalized) {
      continue
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(normalized)
    } catch {
      continue
    }

    const payload = asRecord(parsed)
    if (!payload) {
      continue
    }

    const update = asRecord(asRecord(payload.params)?.update)
    if (
      update &&
      update.sessionUpdate === 'agent_message_chunk' &&
      typeof asRecord(update.content)?.text === 'string'
    ) {
      assistantTranscript += asRecord(update.content)?.text ?? ''
      continue
    }

    const result = asRecord(payload.result)
    if (!result) {
      continue
    }

    if (typeof result.stopReason === 'string' && result.stopReason.trim()) {
      stopReason = result.stopReason.trim()
    }

    const outcome = asRecord(result.outcome)
    if (outcome && typeof outcome.optionId === 'string' && outcome.optionId.trim()) {
      permissionOutcome = outcome.optionId.trim()
    }
  }

  return {
    stopReason,
    permissionOutcome,
    structuredResult: extractStructuredResult(assistantTranscript),
  }
}

function extractStructuredResult(transcript: string): unknown | null {
  const prefixIndex = transcript.lastIndexOf(RESULT_PREFIX)
  if (prefixIndex === -1) {
    return null
  }

  const remainder = transcript.slice(prefixIndex + RESULT_PREFIX.length)
  const jsonObject = extractJsonObject(remainder)
  if (!jsonObject) {
    return null
  }

  try {
    return JSON.parse(jsonObject)
  } catch {
    return null
  }
}

function extractJsonObject(source: string): string | null {
  const startIndex = source.indexOf('{')
  if (startIndex === -1) {
    return null
  }

  let depth = 0
  let inString = false
  let escaping = false

  for (let index = startIndex; index < source.length; index += 1) {
    const char = source[index]
    if (!char) {
      continue
    }

    if (escaping) {
      escaping = false
      continue
    }

    if (char === '\\') {
      escaping = true
      continue
    }

    if (char === '"') {
      inString = !inString
      continue
    }

    if (inString) {
      continue
    }

    if (char === '{') {
      depth += 1
      continue
    }

    if (char === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(startIndex, index + 1)
      }
    }
  }

  return null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}
