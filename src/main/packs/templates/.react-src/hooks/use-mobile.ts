import { useEffect, useState } from 'react'

/** Phone width: below this the app shell hides its sidebar behind a menu button, and panes stack. */
export const MOBILE_BREAKPOINT = 768

/** Whether the window is phone-sized; updates as it's resized. */
export function useIsMobile() {
  const query = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`
  const [mobile, setMobile] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const list = matchMedia(query)
    const onChange = () => setMobile(list.matches)
    list.addEventListener('change', onChange)
    onChange()
    return () => list.removeEventListener('change', onChange)
  }, [query])
  return mobile
}
