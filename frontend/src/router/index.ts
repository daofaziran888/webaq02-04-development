import { defineAsyncComponent, defineComponent, h, ref } from 'vue'
import type { Component } from 'vue'

/**
 * 轻量历史路由（替代 vue-router，削减首屏脚本传输）。
 * 支持本应用的四条路径：
 *   /                       运营概览
 *   /leveling/supplements   水准补测工单视图
 *   /calc/claims            平差领取核对视图
 *   /:moduleKey             18 个共享工作台模块（如 /leveling、/calc）
 * 并提供与旧用法兼容的 <RouterLink to="..."> 组件。
 */

const Overview = defineAsyncComponent(() => import('@/views/Overview.vue'))
const WorkbenchView = defineAsyncComponent(() => import('@/views/WorkbenchView.vue'))
const SupplementBoard = defineAsyncComponent(() => import('@/views/SupplementBoard.vue'))
const CalcClaimBoard = defineAsyncComponent(() => import('@/views/CalcClaimBoard.vue'))

export interface MiniRoute {
  path: string
  name: string
  component: Component
  props: Record<string, string>
}

function matchPath(pathname: string): MiniRoute {
  const path = pathname || '/'
  if (path === '/') {
    return { path, name: 'overview', component: Overview, props: {} }
  }
  if (path === '/leveling/supplements') {
    return { path, name: 'supplement-board', component: SupplementBoard, props: {} }
  }
  if (path === '/calc/claims') {
    return { path, name: 'calc-claims', component: CalcClaimBoard, props: {} }
  }
  const moduleMatch = path.match(/^\/([A-Za-z0-9_-]+)\/?$/)
  if (moduleMatch) {
    return {
      path,
      name: 'module',
      component: WorkbenchView,
      props: { moduleKey: decodeURIComponent(moduleMatch[1]) },
    }
  }
  // 未知路径回到概览，避免白屏
  return { path, name: 'overview', component: Overview, props: {} }
}

export const currentRoute = ref<MiniRoute>(matchPath(typeof window === 'undefined' ? '/' : window.location.pathname))

export function navigate(to: string): void {
  if (typeof window === 'undefined') return
  const url = new URL(to, window.location.origin)
  window.history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`)
  currentRoute.value = matchPath(url.pathname)
  window.scrollTo({ top: 0 })
}

export function initRouter(): void {
  if (typeof window === 'undefined') return
  currentRoute.value = matchPath(window.location.pathname)
  window.addEventListener('popstate', () => {
    currentRoute.value = matchPath(window.location.pathname)
  })
}

function isActive(to: string, exact: boolean): boolean {
  const current = currentRoute.value.path
  if (exact) return current === to
  return current === to || current.startsWith(`${to.replace(/\/$/, '')}/`)
}

/** 与 vue-router 的 RouterLink 用法兼容：<RouterLink to="/leveling">文案</RouterLink> */
export const RouterLink = defineComponent({
  name: 'RouterLink',
  props: {
    to: { type: String, required: true },
    replace: { type: Boolean, default: false },
  },
  setup(props, { slots, attrs }) {
    return () => {
      const exact = isActive(props.to, true)
      const inclusive = isActive(props.to, false)
      const classes = [
        attrs.class as string | undefined,
        exact ? 'router-link-exact-active router-link-active' : inclusive ? 'router-link-active' : '',
      ].filter(Boolean)
      const parentOnClick = attrs.onClick as ((event: MouseEvent) => void) | undefined
      return h(
        'a',
        {
          ...attrs,
          class: classes,
          href: props.to,
          onClick: (event: MouseEvent) => {
            if (event.defaultPrevented) return
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
              parentOnClick?.(event)
              return
            }
            event.preventDefault()
            navigate(props.to)
            parentOnClick?.(event)
          },
        },
        slots.default?.(),
      )
    }
  },
})
