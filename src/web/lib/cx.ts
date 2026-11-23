/** Join class names, skipping falsy ones. */
export const cx = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' ')

/** For a link or button that is one line of text: an invisible touch area at least 40 px tall on a phone, without moving the text. */
export const TOUCH = 'relative after:absolute after:inset-x-0 after:-inset-y-3 md:after:hidden'
