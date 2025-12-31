// @ts-check
import { Component as ReactComponent } from 'react'

/**
 * @typedef {{
 *   value?: any,
 *   as?: any,
 *   className?: any,
 *   style?: any,
 *   duration?: any,
 *   [key: string]: any,
 * }} AnimatedNumberProps
 *
 * @typedef {{
 *   hasValue: boolean,
 *   current: any,
 *   previous: any,
 *   settling: boolean,
 * }} AnimatedNumberState
 *
 * @typedef {{
 *   props: AnimatedNumberProps,
 *   state: AnimatedNumberState,
 *   setState: (state: Partial<AnimatedNumberState>) => void,
 *   settleTimer?: number,
 * }} TypedAnimatedNumber
 */

/**
 * @extends {ReactComponent<AnimatedNumberProps, AnimatedNumberState>}
 */
export default class AnimatedNumber extends ReactComponent {
  static getDerivedStateFromProps(nextProps, prevState) {
    if (!prevState.hasValue) {
      return {
        hasValue: true,
        current: nextProps.value,
        previous: undefined,
        settling: true,
      }
    }

    if (Object.is(prevState.current, nextProps.value)) return null

    return {
      current: nextProps.value,
      previous: prevState.current,
      settling: true,
    }
  }

  state = {
    hasValue: false,
    current: /** @type {TypedAnimatedNumber} */ (/** @type {unknown} */ (this)).props.value,
    previous: undefined,
    settling: true,
  }

  componentDidMount() {
    this.queueSettle()
  }

  componentDidUpdate(prevProps) {
    const animThis = /** @type {TypedAnimatedNumber} */ (/** @type {unknown} */ (this))
    if (!Object.is(prevProps.value, animThis.props.value)) {
      this.queueSettle()
    }
  }

  componentWillUnmount() {
    const animThis = /** @type {TypedAnimatedNumber} */ (/** @type {unknown} */ (this))
    window.clearTimeout(animThis.settleTimer)
  }

  queueSettle() {
    const animThis = /** @type {TypedAnimatedNumber} */ (/** @type {unknown} */ (this))
    const duration = animThis.props.duration ?? 280
    window.clearTimeout(animThis.settleTimer)
    animThis.settleTimer = window.setTimeout(() => {
      animThis.setState({ previous: undefined, settling: false })
    }, duration)
  }

  render() {
    const animThis = /** @type {TypedAnimatedNumber} */ (/** @type {unknown} */ (this))
    const {
      as: RenderComponent = 'span',
      className = '',
      style = {},
      duration = 280,
      ...props
    } = animThis.props
    delete props.value
    const isRolling = animThis.state.previous !== undefined

    return (
      <RenderComponent
        {...props}
        className={['animated-number', className].filter(Boolean).join(' ')}
        data-settling={animThis.state.settling ? 'true' : 'false'}
        data-prev-value={String(animThis.state.previous ?? '')}
        style={{
          display: 'inline-block',
          animation: `metric-settle ${duration}ms ease-out both`,
          ...style,
        }}
      >
        {isRolling && (
          <span
            data-testid={props['data-testid'] ? `${props['data-testid']}-previous` : undefined}
            aria-hidden="true"
            style={{
              display: 'inline-block',
              opacity: 0.6,
              transform: 'translateY(4px)',
              transition: `opacity ${duration}ms ease-out, transform ${duration}ms ease-out`,
            }}
          >
            {animThis.state.previous}
          </span>
        )}
        <span
          data-testid={props['data-testid'] ? `${props['data-testid']}-current` : undefined}
          style={{
            display: 'inline-block',
            marginLeft: isRolling ? 4 : 0,
            opacity: 1,
            transform: 'translateY(0)',
            transition: `opacity ${duration}ms ease-out, transform ${duration}ms ease-out`,
          }}
        >
          {animThis.state.current}
        </span>
      </RenderComponent>
    )
  }
}
