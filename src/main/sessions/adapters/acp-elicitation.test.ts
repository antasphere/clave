import { describe, expect, it } from 'vitest'
import { parseAcpElicitation, serializeAcpElicitationAnswers } from './acp-elicitation'

describe('parseAcpElicitation', () => {
  it('parses agy acp single-select q1 + q1_other into one AgentQuestion', () => {
    const parsed = parseAcpElicitation({
      sessionId: 'ses_1',
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: {
            type: 'string',
            title: 'Which language?',
            oneOf: [
              { const: 'opt_ts', title: 'TypeScript' },
              { const: 'opt_rs', title: 'Rust' }
            ]
          },
          q1_other: {
            type: 'string',
            title: 'Other',
            description: 'Optional free-form answer to: Which language?'
          }
        }
      }
    })
    expect(parsed).toEqual({
      kind: 'questions',
      sessionId: 'ses_1',
      message: 'The agent has a question.',
      questions: [
        {
          id: 'q1',
          question: 'Which language?',
          options: [{ label: 'TypeScript' }, { label: 'Rust' }]
        }
      ],
      fields: [
        {
          key: 'q1',
          selectKey: 'q1',
          writeInKey: 'q1_other',
          multiSelect: false,
          valueType: 'string',
          options: [
            { id: 'opt_ts', label: 'TypeScript' },
            { id: 'opt_rs', label: 'Rust' }
          ]
        }
      ]
    })
  })

  it('parses multi-select, free-form-only qN_other, and sorts q1..q10 numerically', () => {
    const properties: Record<string, unknown> = {}
    // Deliberately insert q10 before q2 to verify numeric sorting.
    properties.q10_other = { type: 'string', title: 'Anything else?' }
    properties.q2 = {
      type: 'array',
      title: 'Which checks?',
      items: {
        anyOf: [
          { const: 'a', title: 'Lint, format' },
          { const: 'b', title: 'Unit tests' }
        ]
      }
    }
    properties.q2_other = { type: 'string', title: 'Other' }
    properties.q1 = {
      type: 'string',
      title: 'Target?',
      oneOf: [{ const: 'dev', title: 'Dev' }]
    }
    properties.q1_other = { type: 'string', title: 'Other' }

    const parsed = parseAcpElicitation({
      mode: 'form',
      message: 'The agent has 3 questions.',
      requestedSchema: { type: 'object', properties }
    })
    expect(parsed?.kind).toBe('questions')
    if (parsed?.kind !== 'questions') return
    expect(parsed.questions).toEqual([
      { id: 'q1', question: 'Target?', options: [{ label: 'Dev' }] },
      {
        id: 'q2',
        question: 'Which checks?',
        options: [{ label: 'Lint, format' }, { label: 'Unit tests' }],
        multiSelect: true
      },
      { id: 'q10_other', question: 'Anything else?', options: [] }
    ])
  })

  it('parses empty-schema form elicitation as a confirmation', () => {
    expect(
      parseAcpElicitation({
        sessionId: 'ses_1',
        mode: 'form',
        message: 'Proceed with deploy?',
        requestedSchema: { type: 'object', properties: {} }
      })
    ).toEqual({
      kind: 'confirm',
      sessionId: 'ses_1',
      message: 'Proceed with deploy?'
    })
  })

  it('parses generic JSON-Schema form properties (enum, boolean, number, string)', () => {
    const parsed = parseAcpElicitation({
      mode: 'form',
      message: 'Configure deployment',
      requestedSchema: {
        type: 'object',
        properties: {
          env: {
            type: 'string',
            title: 'Environment',
            enum: ['staging', 'prod'],
            enumNames: ['Staging', 'Production']
          },
          dryRun: { type: 'boolean', title: 'Dry run?' },
          retries: { type: 'integer', title: 'Retry count' },
          note: { type: 'string', title: 'Note' }
        },
        required: ['env', 'note']
      }
    })
    expect(parsed?.kind).toBe('questions')
    if (parsed?.kind !== 'questions') return
    expect(parsed.questions).toEqual([
      {
        id: 'env',
        question: 'Environment',
        options: [{ label: 'Staging' }, { label: 'Production' }]
      },
      { id: 'dryRun', question: 'Dry run?', options: [{ label: 'Yes' }, { label: 'No' }] },
      { id: 'retries', question: 'Retry count', options: [] },
      { id: 'note', question: 'Note', options: [] }
    ])
    expect(parsed.fields.map((f) => [f.key, !!f.required])).toEqual([
      ['env', true],
      ['dryRun', false],
      ['retries', false],
      ['note', true]
    ])
  })

  it('rejects non-form modes and malformed schemas', () => {
    expect(parseAcpElicitation({ mode: 'url', url: 'https://example.com' })).toBeNull()
    expect(parseAcpElicitation({ mode: 'form', requestedSchema: { type: 'array' } })).toBeNull()
    expect(
      parseAcpElicitation({
        mode: 'form',
        requestedSchema: { type: 'object', properties: { __proto__: { type: 'string' } } }
      })
    ).not.toBeNull() // Note: JS object literal `{ __proto__: ... }` does not create an own property
    const badProps = Object.create(null) as Record<string, unknown>
    badProps['__proto__'] = { type: 'string' }
    expect(
      parseAcpElicitation({
        mode: 'form',
        requestedSchema: { type: 'object', properties: badProps }
      })
    ).toBeNull()
    expect(parseAcpElicitation(null)).toBeNull()
  })
})

describe('serializeAcpElicitationAnswers', () => {
  it('maps single-select option label to option.const and custom/edited text to qN_other', () => {
    const parsed = parseAcpElicitation({
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: {
            type: 'string',
            title: 'Which language?',
            oneOf: [
              { const: 'opt_ts', title: 'TypeScript' },
              { const: 'opt_rs', title: 'Rust' }
            ]
          },
          q1_other: { type: 'string', title: 'Other' }
        }
      }
    })
    if (parsed?.kind !== 'questions') throw new Error('expected questions')

    expect(serializeAcpElicitationAnswers(parsed.fields, { q1: 'TypeScript' })).toEqual({
      q1: 'opt_ts'
    })
    expect(
      serializeAcpElicitationAnswers(parsed.fields, { q1: 'TypeScript, with strict mode' })
    ).toEqual({
      q1_other: 'TypeScript, with strict mode'
    })
    expect(serializeAcpElicitationAnswers(parsed.fields, { q1: 'Go' })).toEqual({
      q1_other: 'Go'
    })
  })

  it('handles multi-select with commas inside option labels AND trailing write-in text', () => {
    const parsed = parseAcpElicitation({
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: {
            type: 'array',
            title: 'Which checks?',
            items: {
              anyOf: [
                { const: 'chk_lint', title: 'Lint, format' },
                { const: 'chk_unit', title: 'Unit tests' },
                { const: 'chk_e2e', title: 'E2E' }
              ]
            }
          },
          q1_other: { type: 'string', title: 'Other' }
        }
      }
    })
    if (parsed?.kind !== 'questions') throw new Error('expected questions')

    // Comma-joined string from Clave's nativeAnswers()
    expect(
      serializeAcpElicitationAnswers(parsed.fields, {
        q1: 'Lint, format, Unit tests, also smoke test, please'
      })
    ).toEqual({
      q1: ['chk_lint', 'chk_unit'],
      q1_other: 'also smoke test, please'
    })

    // Array form
    expect(
      serializeAcpElicitationAnswers(parsed.fields, {
        q1: ['Lint, format', 'E2E', 'custom note']
      })
    ).toEqual({
      q1: ['chk_lint', 'chk_e2e'],
      q1_other: 'custom note'
    })

    // Own words only
    expect(
      serializeAcpElicitationAnswers(parsed.fields, {
        q1: 'only typecheck'
      })
    ).toEqual({
      q1_other: 'only typecheck'
    })
  })

  it('serializes free-form-only and generic typed fields (boolean, integer, enum)', () => {
    const parsed = parseAcpElicitation({
      mode: 'form',
      message: 'Configure',
      requestedSchema: {
        type: 'object',
        properties: {
          env: {
            type: 'string',
            title: 'Env',
            enum: ['staging', 'prod'],
            enumNames: ['Staging', 'Production']
          },
          dryRun: { type: 'boolean', title: 'Dry run?' },
          retries: { type: 'integer', title: 'Retries' },
          note: { type: 'string', title: 'Note' }
        }
      }
    })
    if (parsed?.kind !== 'questions') throw new Error('expected questions')

    expect(
      serializeAcpElicitationAnswers(parsed.fields, {
        env: 'Production',
        dryRun: 'Yes',
        retries: '3',
        note: 'ship it'
      })
    ).toEqual({
      env: 'prod',
      dryRun: true,
      retries: 3,
      note: 'ship it'
    })
  })
})
