// WeaveForge override (next.config.mjs swaps it in): the bar portals into the host's toolbar row.
import { useTranslation } from 'react-i18next'
import { ToolbarMenuBar } from '@/features/ide-react/components/toolbar/menu-bar'
import { ToolbarProjectTitle } from '@/features/ide-react/components/toolbar/project-title'
import { OnlineUsers } from '@/features/ide-react/components/toolbar/online-users'
import ShareProjectButton from '@/features/ide-react/components/toolbar/share-project-button'
import ChangeLayoutButton from '@/features/ide-react/components/toolbar/change-layout-button'
import ShowHistoryButton from '@/features/ide-react/components/toolbar/show-history-button'
import RequestAccessButton from '@/features/ide-react/components/toolbar/request-access-button'
import { useLayoutContext } from '@/shared/context/layout-context'
import BackToEditorButton from '@/features/editor-navigation-toolbar/components/back-to-editor-button'
import { useCallback } from 'react'
import * as eventTracking from '@/infrastructure/event-tracking'
import { ToolbarLogos } from '@/features/ide-react/components/toolbar/logos'
import { useEditorContext } from '@/shared/context/editor-context'
import importOverleafModules from '../../../../../../../../ol-shims/import-overleaf-module'
import UpgradeButton from '@/features/ide-react/components/toolbar/upgrade-button'
import getMeta from '@/utils/meta'
import { useIdeReactContext } from '@/features/ide-react/context/ide-react-context'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import useIsNetworkStalled from '@/features/ide-react/hooks/use-is-network-stalled'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import OfflineIndicator from '@/features/ide-react/components/toolbar/offline-indicator'
import { createPortal } from 'react-dom'
import { useToolbarTarget } from '../../../../../../../toolbar-target'

const [publishModalModules] = importOverleafModules('publishModalToolbarButton')
const SubmitProjectButton = publishModalModules?.import.default

const ToolbarBar = () => {
  const { view, restoreView, focusMode, setFocusMode, pdfLayout, setView } =
    useLayoutContext()
  const { cobranding, isRestrictedTokenMember } = useEditorContext()
  const { permissionsLevel } = useIdeReactContext()
  const showUpgradePrompt = getMeta('ol-showUpgradePrompt')
  const improvedFlakyConnections = useFeatureFlag(
    'intermittent-connection-improvements'
  )
  const { t } = useTranslation()

  const isOfflineDueToNetworkStall = useIsNetworkStalled()
  const shouldDisplaySubmitButton =
    (permissionsLevel === 'owner' || permissionsLevel === 'readAndWrite') &&
    SubmitProjectButton

  const handleBackToEditorClick = useCallback(() => {
    eventTracking.sendMB('navigation-clicked-history', { action: 'close' })
    restoreView()
  }, [restoreView])

  const handleExitFocusMode = useCallback(() => {
    setFocusMode(false)
    eventTracking.sendMB('focus-mode-exit')
  }, [setFocusMode])

  const handleSwitchView = useCallback(() => {
    const newView = view === 'pdf' ? 'editor' : 'pdf'
    setView(newView)
    eventTracking.sendMB('focus-mode-switch-view', { view: newView })
  }, [view, setView])

  if (focusMode) {
    const showViewSwitcher = pdfLayout === 'flat'
    const switchTooltip =
      view === 'pdf' ? t('switch_to_editor') : t('switch_to_pdf')
    const switchIcon = view === 'pdf' ? 'edit' : 'picture_as_pdf'

    return (
      <nav className="ide-redesign-toolbar" aria-label={t('project_actions')}>
        <div className="ide-redesign-toolbar-menu">
          <ToolbarLogos cobranding={cobranding} />
        </div>
        <ToolbarProjectTitle />
        <div className="ide-redesign-toolbar-actions-wrapper">
          {improvedFlakyConnections && (
            <OfflineIndicator isOffline={isOfflineDueToNetworkStall} />
          )}
          <div className="ide-redesign-toolbar-actions">
            {showViewSwitcher && (
              <div className="ide-redesign-toolbar-button-container">
                <OLTooltip
                  id="tooltip-switch-view"
                  description={switchTooltip}
                  overlayProps={{ delay: 0, placement: 'bottom' }}
                >
                  <OLIconButton
                    icon={switchIcon}
                    className="ide-redesign-toolbar-button-subdued ide-redesign-toolbar-button-icon"
                    onClick={handleSwitchView}
                    accessibilityLabel={switchTooltip}
                  />
                </OLTooltip>
              </div>
            )}
            <ChangeLayoutButton />
            <div className="ide-redesign-toolbar-button-container">
              <OLTooltip
                id="tooltip-exit-focus-mode"
                description={t('exit_focus_mode')}
                overlayProps={{ delay: 0, placement: 'bottom' }}
              >
                <OLIconButton
                  icon="close_fullscreen"
                  className="ide-redesign-toolbar-button-subdued ide-redesign-toolbar-button-icon"
                  onClick={handleExitFocusMode}
                  accessibilityLabel={t('exit_focus_mode')}
                />
              </OLTooltip>
            </div>
          </div>
        </div>
      </nav>
    )
  }

  if (view === 'history') {
    return (
      <nav className="ide-redesign-toolbar" aria-label={t('project_actions')}>
        <div className="d-flex align-items-center">
          <BackToEditorButton onClick={handleBackToEditorClick} />
        </div>
        <ToolbarProjectTitle />
        <div /> {/* Empty div used for spacing */}
      </nav>
    )
  }

  return (
    <nav className="ide-redesign-toolbar" aria-label={t('project_actions')}>
      <div className="ide-redesign-toolbar-menu">
        <ToolbarLogos cobranding={cobranding} />
        <ToolbarMenuBar />
        {showUpgradePrompt && <UpgradeButton />}
      </div>
      <ToolbarProjectTitle />
      <div className="ide-redesign-toolbar-actions-wrapper">
        {improvedFlakyConnections && (
          <OfflineIndicator isOffline={isOfflineDueToNetworkStall} />
        )}
        <div className="ide-redesign-toolbar-actions">
          {!isOfflineDueToNetworkStall && <OnlineUsers />}
          <RequestAccessButton />
          {!isRestrictedTokenMember && <ShowHistoryButton />}
          <ChangeLayoutButton />
          {shouldDisplaySubmitButton && cobranding && (
            <SubmitProjectButton cobranding={cobranding} />
          )}
          <ShareProjectButton />
        </div>
      </div>
    </nav>
  )
}

// WeaveForge: the bar renders into the host's toolbar row, and only while the host gives one.
export const Toolbar = () => {
  const target = useToolbarTarget()
  return target ? createPortal(<ToolbarBar />, target) : null
}
