// @ts-check
/**
 * @param {{ as?: any, className?: any, children?: any, [key: string]: any }} props
 */
export default function PanelMount({ as: Component = 'div', className = '', children, ...props }) {
  const hasExplicitPaneMotion = /\bpane-slide-[lr]\b/.test(className)
  return (
    <Component
      {...props}
      className={[hasExplicitPaneMotion ? '' : 'panel-mount', className].filter(Boolean).join(' ')}
    >
      {children}
    </Component>
  )
}
