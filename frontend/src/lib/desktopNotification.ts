interface DesktopNotificationOptions {
  title: string
  body: string
  tag: string
  icon?: string
  onClick?: () => void
}

export async function showDesktopNotification({
  title,
  body,
  tag,
  icon = '/AutoQA_logo.png',
  onClick,
}: DesktopNotificationOptions): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false

  let permission = Notification.permission
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission()
    } catch {
      return false
    }
  }
  if (permission !== 'granted') return false

  try {
    const notification = new Notification(title, { body, icon, tag })
    notification.onclick = () => {
      window.focus()
      notification.close()
      onClick?.()
    }
    return true
  } catch {
    return false
  }
}
