<script setup lang="ts">
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import OrcaAccountRing from '../OrcaAccountRing.vue'

defineProps<{
  open: boolean
  expanded: boolean
  tucked: boolean
  motionReduced: boolean
  pillTransition: GsapTransitionSpec
  actionTapPose?: GsapPose
  accounts: OrcaAccountItem[]
  refreshing: boolean
  switchingAccountId: string | null
  error?: string
  formatQuotaLine: (acc: OrcaAccountItem) => string
}>()

const emit = defineEmits<{
  hoverEnter: []
  hoverLeave: []
  refresh: []
  close: []
  switchAccount: [acc: OrcaAccountItem]
}>()
</script>

<template>
  <!-- 纯 Orca 双账号一键无头切号微卡（严格落在顶栏 HRGN 内，零独立弹窗、零外网请求） -->
  <GsapPresence
    :initial="motionReduced ? false : { opacity: 0, y: -4, scale: 0.96 }"
    :animate="{ opacity: 1, y: 0, scale: 1 }"
    :exit="motionReduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.96 }"
    :transition="pillTransition"
  >
    <div
      v-if="open && !expanded && !tucked && accounts.length"
      key="orca-accounts-card"
      class="capsule-orca-accounts"
      role="region"
      aria-label="Orca 双账号一键无头切换"
      @pointerdown.stop
      @pointerenter="emit('hoverEnter')"
      @pointerleave="emit('hoverLeave')"
    >
      <div class="orca-card-head">
        <span class="orca-card-title">Orca 无头双账号</span>
        <div class="orca-card-head-actions">
          <button
            type="button"
            class="orca-card-icon-btn"
            :disabled="refreshing || !!switchingAccountId"
            title="立即刷新 Orca 托管账号状态"
            aria-label="刷新 Orca 账号"
            @click.stop="emit('refresh')"
          >
            <Icon name="refresh" :size="11" />
          </button>
          <button
            type="button"
            class="orca-card-icon-btn"
            title="收起账号卡"
            aria-label="关闭 Orca 账号切换卡"
            @click.stop="emit('close')"
          >
            <Icon name="close" :size="11" />
          </button>
        </div>
      </div>
      <div class="orca-card-grid">
        <button
          v-for="acc in accounts"
          :key="acc.id"
          v-gsap-press="actionTapPose"
          type="button"
          class="orca-account-chip"
          :class="{ 'is-active': acc.active, 'is-limited': acc.quota.rateLimited, 'is-switching': switchingAccountId === acc.id }"
          :disabled="acc.active || !!switchingAccountId"
          :title="acc.active ? `当前活跃账号：${acc.email}` : `点击无头切换至 ${acc.email}`"
          @click.stop="emit('switchAccount', acc)"
        >
          <div class="orca-chip-top">
            <OrcaAccountRing
              :primary="acc"
              :secondary="null"
              :switching="switchingAccountId === acc.id"
              :active="acc.active"
            />
            <span class="orca-chip-name">{{ acc.shortLabel }}</span>
            <span v-if="acc.active" class="orca-chip-tag">当前</span>
            <span v-else-if="switchingAccountId === acc.id" class="orca-chip-tag">切换中</span>
            <span v-else class="orca-chip-tag switchable">切换</span>
          </div>
          <span class="orca-chip-meta">{{ formatQuotaLine(acc) }}</span>
        </button>
      </div>
      <div v-if="error" class="orca-card-error" role="status" aria-live="polite">
        <span class="orca-card-error-text" :title="error">{{ error }}</span>
        <button
          type="button"
          class="orca-card-error-retry"
          :disabled="refreshing || !!switchingAccountId"
          aria-label="重试刷新 Orca 账号"
          @click.stop="emit('refresh')"
        >重试</button>
      </div>
    </div>
  </GsapPresence>
</template>
