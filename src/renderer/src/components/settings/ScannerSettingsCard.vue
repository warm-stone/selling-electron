<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { AppSettings, ScannerCase } from '../../../../shared/types'
import { extractIpcErrorMessage } from '@renderer/utils/ipc-error'

/**
 * 设置页·卡片：扫码设置（强制输入大小写）。
 *
 * 卡片自治（ShopInfoCard / PrintSettingsCard 同款模式）：挂载时 settings:get
 * 回显、保存走 settings:set、toast 本组件闭环，只写 scanner_case 键（与其它卡
 * 保存键集零重叠）。
 *
 * 生效范围：仅扫码枪输入（商品条码与 SN）；手动输入不转换，既有数据不变。
 * 主进程扫码桥每次扫码实时读取该设置，保存后无需重启。
 */

interface ScannerCaseOption {
  value: ScannerCase
  label: string
  desc: string
}

const CASE_OPTIONS: ScannerCaseOption[] = [
  { value: 'none', label: '不做转换', desc: '保持扫码枪原始输出' },
  { value: 'upper', label: '大写', desc: '仅扫码枪输入字母转大写' },
  { value: 'lower', label: '小写', desc: '仅扫码枪输入字母转小写' }
]

const loading = ref(true)
const saving = ref(false)

const scannerForm = reactive<{ scanner_case: ScannerCase }>({ scanner_case: 'none' })

onMounted(async () => {
  try {
    const settings: AppSettings = await window.api.settings.get()
    scannerForm.scanner_case = settings.scanner_case
  } catch (err) {
    ElMessage.error(`设置加载失败：${extractIpcErrorMessage(err)}`)
  } finally {
    loading.value = false
  }
})

async function saveScanner(): Promise<void> {
  saving.value = true
  try {
    await window.api.settings.set({ scanner_case: scannerForm.scanner_case })
    ElMessage.success('扫码设置已保存')
  } catch (err) {
    ElMessage.error(`保存失败：${extractIpcErrorMessage(err)}`)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-card
    v-loading="loading"
    class="settings-card"
    shadow="never"
  >
    <template #header>
      <div class="card-head">
        <span
          class="card-head__marker"
          aria-hidden="true"
        />
        <span class="card-head__title">扫码设置</span>
        <span class="card-head__desc">修正扫码枪输入的大小写</span>
      </div>
    </template>

    <el-form
      label-position="top"
      class="settings-form"
      @submit.prevent
    >
      <el-form-item label="强制输入">
        <el-radio-group
          v-model="scannerForm.scanner_case"
          class="scanner-case-group"
          data-testid="scanner-case-group"
        >
          <el-radio
            v-for="opt in CASE_OPTIONS"
            :key="opt.value"
            :value="opt.value"
            border
            class="scanner-case-radio"
            :data-testid="`scanner-case-${opt.value}`"
          >
            <span class="scanner-case-radio__title">{{ opt.label }}</span>
            <span class="scanner-case-radio__desc">{{ opt.desc }}</span>
          </el-radio>
        </el-radio-group>
        <div class="field-hint">
          仅对扫码枪输入生效：把商品条码与 SN 的扫码结果转换为所选大小写；手动输入不变。
          不修改已有商品条码 / SN 数据，设置后只影响之后的扫码。
        </div>
      </el-form-item>
    </el-form>

    <footer class="card-foot">
      <span class="card-foot__hint">保存后立即生效，无需重启。</span>
      <el-button
        type="primary"
        data-testid="save-scanner-btn"
        :loading="saving"
        @click="saveScanner"
      >
        保存
      </el-button>
    </footer>
  </el-card>
</template>

<style scoped>
.scanner-case-group {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: stretch;
}

.scanner-case-radio {
  height: auto;
  margin-right: 0;
  padding: 8px 14px;
}

.scanner-case-radio :deep(.el-radio__label) {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 8px;
  white-space: normal;
}

.scanner-case-radio__title {
  font-size: 14px;
  font-weight: 600;
}

.scanner-case-radio__desc {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
