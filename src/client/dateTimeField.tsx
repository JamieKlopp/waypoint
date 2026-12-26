import { useEffect, useRef } from 'react'
import { fromLocalInput, toLocalInput } from './format'

/**
 * A datetime-local input that stays smooth while typing.
 *
 * The browser fires change events for every segment edit, and a half-typed
 * value (for example the hour "1" on the way to "10") can come through empty
 * or different. Saving on every change, then reloading the card from the
 * server or from a live update, rewrote the controlled value and made the
 * field jump. This field is uncontrolled: React never writes its value while
 * the user is typing. Outside updates are applied only when it does not have
 * focus, and the value is saved once on blur or Enter. A partially filled
 * value is dropped and the saved value comes back.
 */
export function DateTimeField({
  value,
  disabled,
  onCommit,
  ...rest
}: {
  value: string | null
  disabled?: boolean
  onCommit: (iso: string | null) => void
  'aria-label'?: string
  title?: string
}) {
  const saved = toLocalInput(value)
  const inputRef = useRef<HTMLInputElement>(null)
  const focused = useRef(false)
  const savedRef = useRef(saved)
  const badRef = useRef(false)
  const draftRef = useRef(saved)
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit

  useEffect(() => {
    savedRef.current = saved
    const el = inputRef.current
    if (el && !focused.current && el.value !== saved) {
      el.value = saved
      badRef.current = false
    }
    if (!focused.current) draftRef.current = saved
  }, [saved])

  function commit() {
    const el = inputRef.current
    if (badRef.current) {
      if (el) el.value = savedRef.current
      badRef.current = false
      return
    }
    const next = el ? el.value : draftRef.current
    if (next === savedRef.current) return
    if (next && fromLocalInput(next) === null) {
      if (el) el.value = savedRef.current
      return
    }
    savedRef.current = next
    commitRef.current(fromLocalInput(next))
  }

  // Closing the card while the field is still focused should not lose the edit.
  useEffect(() => {
    return () => {
      if (focused.current) {
        focused.current = false
        commit()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <input
      {...rest}
      ref={inputRef}
      type="datetime-local"
      disabled={disabled}
      defaultValue={saved}
      onFocus={() => {
        focused.current = true
      }}
      onInput={(event) => {
        badRef.current = event.currentTarget.validity.badInput
        draftRef.current = event.currentTarget.value
      }}
      onChange={(event) => {
        badRef.current = event.currentTarget.validity.badInput
        draftRef.current = event.currentTarget.value
      }}
      onBlur={() => {
        focused.current = false
        commit()
        // Another user may have changed this date while we were typing the same value.
        const el = inputRef.current
        if (el && el.value !== savedRef.current && !badRef.current) el.value = savedRef.current
      }}
      onKeyDown={(event) => {
        const el = inputRef.current
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape' && el && (el.value !== savedRef.current || badRef.current)) {
          // Revert the draft instead of closing the card.
          event.stopPropagation()
          el.value = savedRef.current
          badRef.current = false
        }
      }}
    />
  )
}
