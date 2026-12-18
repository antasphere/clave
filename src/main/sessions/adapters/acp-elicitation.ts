import type { AgentQuestion } from '../../../shared/session-model'
import { isQuestionAnswerKey } from '../../../../packages/server/src/requests/question-key'
import { object } from './acp-client'

/**
 * Agent Client Protocol `elicitation/create` form parsing and answer
 * serialization. Antigravity (`agy acp`) routes its native `ask_question` tool
 * over `elicitation/create` when the client advertises
 * `clientCapabilities.elicitation.form`, encoding each 1-based question as a
 * `qN` choice property paired with a `qN_other` write-in string property (or
 * `qN_other` alone when a question has no options). Generic ACP / MCP form
 * schemas and empty-schema confirmations are also supported.
 */

export interface ElicitationOptionMeta {
  /** Schema `const` / enum value the agent expects back in `content`. */
  id: string
  /** Display label shown to the reader in Clave's question card. */
  label: string
}

export interface ElicitationFieldMeta {
  /** Key in `AgentQuestion.id` and Clave's `answers` record. */
  key: string
  /** Schema property key holding selected option id(s), when choice-based. */
  selectKey?: string
  /** Schema property key holding free-form / write-in text, when available. */
  writeInKey?: string
  /** True when `selectKey` expects a JSON array of option ids. */
  multiSelect: boolean
  /** Underlying JSON Schema value type for serialization. */
  valueType: 'string' | 'array' | 'boolean' | 'number' | 'integer'
  /** True when the schema's `required` list marks this field required. */
  required?: boolean
  options: ElicitationOptionMeta[]
}

export type ParsedAcpElicitation =
  | {
      kind: 'questions'
      sessionId?: string
      message: string
      questions: AgentQuestion[]
      fields: ElicitationFieldMeta[]
    }
  | {
      kind: 'confirm'
      sessionId?: string
      message: string
    }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const AGY_QUESTION_KEY = /^q([1-9]\d*)(_other)?$/

function extractEnumOptions(schema: Record<string, unknown>): ElicitationOptionMeta[] {
  const fromConst = (entries: unknown[]): ElicitationOptionMeta[] =>
    entries.flatMap((raw) => {
      const entry = object(raw)
      if (entry.const === undefined || entry.const === null) return []
      const id = String(entry.const)
      if (!id) return []
      const label = text(entry.title) || id
      return [{ id, label }]
    })

  if (Array.isArray(schema.oneOf)) return fromConst(schema.oneOf)
  if (Array.isArray(schema.anyOf)) return fromConst(schema.anyOf)
  if (Array.isArray(schema.enum)) {
    const names = array(schema.enumNames)
    return schema.enum.flatMap((raw, index) => {
      if (raw === undefined || raw === null) return []
      const id = String(raw)
      if (!id) return []
      const label = text(names[index]) || id
      return [{ id, label }]
    })
  }
  return []
}

function extractPropertyOptions(prop: Record<string, unknown>): {
  options: ElicitationOptionMeta[]
  multiSelect: boolean
} {
  if (prop.type === 'array') {
    const items = object(prop.items)
    const options = extractEnumOptions(items)
    return { options, multiSelect: true }
  }
  return { options: extractEnumOptions(prop), multiSelect: false }
}

/** Parse an ACP `elicitation/create` params object into Clave's question or
 *  confirmation shape, or null when unsupported (e.g. URL elicitation or
 *  malformed schema) so the adapter can reject with `-32601`. */
export function parseAcpElicitation(params: unknown): ParsedAcpElicitation | null {
  if (!isRecord(params)) return null
  const mode = text(params.mode)
  if (params.mode !== undefined && mode !== 'form') return null

  const sessionId = text(params.sessionId) || undefined
  const message = text(params.message)
  const rawSchema = params.requestedSchema
  if (rawSchema !== undefined && !isRecord(rawSchema)) return null
  const schema = object(rawSchema)
  if (schema.type !== undefined && schema.type !== 'object') return null

  const rawProps = schema.properties
  if (rawProps !== undefined && !isRecord(rawProps)) return null
  const entries = rawProps ? Object.entries(rawProps) : []
  const requiredSet = new Set(
    array(schema.required).filter((entry): entry is string => typeof entry === 'string')
  )

  if (entries.length === 0) {
    return {
      kind: 'confirm',
      ...(sessionId ? { sessionId } : {}),
      message: message || 'Confirm request'
    }
  }

  // `agy acp` ask_question form: every property is `qN` or `qN_other`.
  const allAgyKeys = entries.every(([key]) => AGY_QUESTION_KEY.test(key))
  if (allAgyKeys) {
    const groups = new Map<
      number,
      {
        selectKey?: string
        selectProp?: Record<string, unknown>
        otherKey?: string
        otherProp?: Record<string, unknown>
      }
    >()
    for (const [key, rawProp] of entries) {
      if (!isRecord(rawProp)) return null
      const match = AGY_QUESTION_KEY.exec(key)!
      const n = Number(match[1])
      const isOther = match[2] === '_other'
      const group = groups.get(n) ?? {}
      if (isOther) {
        group.otherKey = key
        group.otherProp = rawProp
      } else {
        group.selectKey = key
        group.selectProp = rawProp
      }
      groups.set(n, group)
    }

    const ordered = [...groups.entries()].sort(([a], [b]) => a - b)
    const questions: AgentQuestion[] = []
    const fields: ElicitationFieldMeta[] = []
    for (const [, group] of ordered) {
      if (group.selectKey && group.selectProp) {
        if (!isQuestionAnswerKey(group.selectKey)) return null
        const { options, multiSelect } = extractPropertyOptions(group.selectProp)
        const question =
          text(group.selectProp.title) || text(group.selectProp.description) || group.selectKey
        questions.push({
          id: group.selectKey,
          question,
          options: options.map((o) => ({ label: o.label })),
          ...(multiSelect ? { multiSelect: true } : {})
        })
        const isRequired =
          requiredSet.has(group.selectKey) ||
          (group.otherKey ? requiredSet.has(group.otherKey) : false)
        fields.push({
          key: group.selectKey,
          selectKey: group.selectKey,
          ...(group.otherKey ? { writeInKey: group.otherKey } : {}),
          multiSelect,
          valueType: multiSelect ? 'array' : 'string',
          ...(isRequired ? { required: true } : {}),
          options
        })
      } else if (group.otherKey && group.otherProp) {
        if (!isQuestionAnswerKey(group.otherKey)) return null
        const question =
          text(group.otherProp.title) || text(group.otherProp.description) || group.otherKey
        questions.push({
          id: group.otherKey,
          question,
          options: []
        })
        fields.push({
          key: group.otherKey,
          writeInKey: group.otherKey,
          multiSelect: false,
          valueType: 'string',
          ...(requiredSet.has(group.otherKey) ? { required: true } : {}),
          options: []
        })
      }
    }
    if (!questions.length) return null
    return {
      kind: 'questions',
      ...(sessionId ? { sessionId } : {}),
      message,
      questions,
      fields
    }
  }

  // Generic ACP / MCP JSON-Schema form properties.
  const questions: AgentQuestion[] = []
  const fields: ElicitationFieldMeta[] = []
  const seen = new Set<string>()
  for (const [key, rawProp] of entries) {
    if (!isQuestionAnswerKey(key) || seen.has(key) || !isRecord(rawProp)) return null
    seen.add(key)
    const propType = text(rawProp.type) || 'string'
    const question = text(rawProp.title) || text(rawProp.description) || key
    const isRequired = requiredSet.has(key)
    if (propType === 'boolean') {
      const options: ElicitationOptionMeta[] = [
        { id: 'true', label: 'Yes' },
        { id: 'false', label: 'No' }
      ]
      questions.push({ id: key, question, options: options.map((o) => ({ label: o.label })) })
      fields.push({
        key,
        selectKey: key,
        multiSelect: false,
        valueType: 'boolean',
        ...(isRequired ? { required: true } : {}),
        options
      })
    } else if (propType === 'array') {
      const { options } = extractPropertyOptions(rawProp)
      questions.push({
        id: key,
        question,
        options: options.map((o) => ({ label: o.label })),
        multiSelect: true
      })
      fields.push({
        key,
        selectKey: key,
        multiSelect: true,
        valueType: 'array',
        ...(isRequired ? { required: true } : {}),
        options
      })
    } else if (propType === 'number' || propType === 'integer') {
      questions.push({ id: key, question, options: [] })
      fields.push({
        key,
        writeInKey: key,
        multiSelect: false,
        valueType: propType,
        ...(isRequired ? { required: true } : {}),
        options: []
      })
    } else if (propType === 'string') {
      const { options } = extractPropertyOptions(rawProp)
      questions.push({
        id: key,
        question,
        options: options.map((o) => ({ label: o.label }))
      })
      fields.push({
        key,
        ...(options.length ? { selectKey: key } : { writeInKey: key }),
        multiSelect: false,
        valueType: 'string',
        ...(isRequired ? { required: true } : {}),
        options
      })
    } else {
      // Unsupported complex property type (e.g. nested object).
      return null
    }
  }
  if (!questions.length) return null
  return {
    kind: 'questions',
    ...(sessionId ? { sessionId } : {}),
    message,
    questions,
    fields
  }
}

/** Parse a comma-joined multi-select answer string (produced by Clave's
 *  `nativeAnswers`) against known option labels without breaking on option
 *  labels or write-in text that themselves contain ", ". */
function splitMultiSelectString(
  raw: string,
  options: readonly ElicitationOptionMeta[]
): { selectedIds: string[]; otherText: string } {
  // Longest candidates first so an option like "Fast, safe" matches before "Fast".
  const candidates: { text: string; id: string }[] = []
  for (const opt of options) {
    if (opt.label) candidates.push({ text: opt.label, id: opt.id })
    if (opt.id && opt.id !== opt.label) candidates.push({ text: opt.id, id: opt.id })
  }
  candidates.sort((a, b) => b.text.length - a.text.length)

  const selectedIds: string[] = []
  const otherParts: string[] = []
  let pos = 0
  const s = raw.trim()

  while (pos < s.length) {
    while (pos < s.length && (s[pos] === ' ' || s[pos] === ',')) pos++
    if (pos >= s.length) break

    let matched: { text: string; id: string } | undefined
    for (const candidate of candidates) {
      if (!s.startsWith(candidate.text, pos)) continue
      const after = pos + candidate.text.length
      if (after === s.length || s[after] === ',') {
        matched = candidate
        break
      }
    }

    if (matched) {
      if (!selectedIds.includes(matched.id)) selectedIds.push(matched.id)
      pos += matched.text.length
      if (s[pos] === ',') pos++
      if (s[pos] === ' ') pos++
    } else {
      const nextComma = s.indexOf(', ', pos)
      if (nextComma < 0) {
        const rest = s.slice(pos).trim()
        if (rest) otherParts.push(rest)
        break
      }
      const segment = s.slice(pos, nextComma).trim()
      if (segment) otherParts.push(segment)
      pos = nextComma + 2
    }
  }

  return { selectedIds, otherText: otherParts.join(', ') }
}

/** Map Clave's question answers (keyed by `field.key`, carrying option labels
 *  or free-form words) into the ACP `CreateElicitationResult.content` object. */
export function serializeAcpElicitationAnswers(
  fields: readonly ElicitationFieldMeta[],
  answers: Readonly<Record<string, string | readonly string[]>>
): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const field of fields) {
    if (!Object.hasOwn(answers, field.key)) continue
    const raw = answers[field.key]
    if (raw === undefined) continue

    if (field.valueType === 'boolean') {
      const val = (typeof raw === 'string' ? raw : (raw[0] ?? '')).trim().toLowerCase()
      if (!val) continue
      content[field.selectKey ?? field.key] = val === 'yes' || val === 'true' || val === '1'
      continue
    }

    if (field.valueType === 'number' || field.valueType === 'integer') {
      const val = (typeof raw === 'string' ? raw : (raw[0] ?? '')).trim()
      if (!val) continue
      const parsed = Number(val)
      content[field.writeInKey ?? field.key] = Number.isFinite(parsed)
        ? field.valueType === 'integer'
          ? Math.trunc(parsed)
          : parsed
        : val
      continue
    }

    if (!field.selectKey) {
      const val = (typeof raw === 'string' ? raw : raw.join(', ')).trim()
      if (val) content[field.writeInKey ?? field.key] = val
      continue
    }

    if (!field.multiSelect) {
      const val = (typeof raw === 'string' ? raw : raw.join(', ')).trim()
      if (!val) continue
      const matched =
        field.options.find((o) => o.label === val) ?? field.options.find((o) => o.id === val)
      if (matched) content[field.selectKey] = matched.id
      else if (field.writeInKey) content[field.writeInKey] = val
      else content[field.selectKey] = val
      continue
    }

    // Multi-select: handle both string[] and comma-joined string from nativeAnswers.
    let selectedIds: string[] = []
    let otherText = ''
    if (typeof raw === 'string') {
      const split = splitMultiSelectString(raw, field.options)
      selectedIds = split.selectedIds
      otherText = split.otherText
    } else {
      const otherParts: string[] = []
      for (const item of raw) {
        const val = item.trim()
        if (!val) continue
        const matched =
          field.options.find((o) => o.label === val) ?? field.options.find((o) => o.id === val)
        if (matched) {
          if (!selectedIds.includes(matched.id)) selectedIds.push(matched.id)
        } else {
          otherParts.push(val)
        }
      }
      otherText = otherParts.join(', ')
    }

    if (selectedIds.length > 0) content[field.selectKey] = selectedIds
    if (otherText) {
      if (field.writeInKey) content[field.writeInKey] = otherText
      else if (!selectedIds.length) content[field.selectKey] = [otherText]
    }
  }
  return content
}
