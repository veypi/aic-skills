// samples.js — 内置示例（只有协议、没有真实资源文件）：用来确认结构与校验面。
// 舞台对示例用占位图并标「示例」；真实形象走 $fs 打开用户选择的 .ai.json。
import { FORMAT, ANY } from './protocol.js'

export const SAMPLES = {
  star: {
    format: FORMAT,
    name: 'star',
    desc: '黄星 + 墨镜 + 卷发 + 紫色四肢的吉祥物',
    base: { front: 'base_front.webp', side: 'base_side.webp', back: 'base_back.webp' },
    scenes: ['avatar', 'half', 'full'],
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'avatar_idle_calm.webp' },
      { scene: 'avatar', state: 'idle', emotion: 'happy', src: 'avatar_idle_happy.webp' },
      { scene: 'avatar', state: 'thinking', emotion: ANY, src: 'avatar_thinking.webp' },
      { scene: 'half', state: 'idle', emotion: 'calm', src: 'half_idle_calm.mp4', loop: true },
      { scene: 'half', state: 'idle', emotion: 'excited', src: 'half_idle_excited.mp4', loop: true },
      {
        scene: 'full', state: 'idle', emotion: 'calm', src: 'full_idle_calm.mp4',
        loop: true, alpha: 'full_idle_calm_alpha.mp4',
      },
      {
        scene: 'full', state: 'idle', emotion: 'excited', src: 'full_idle_excited.mp4',
        loop: true, alpha: 'full_idle_excited_alpha.mp4',
      },
      { scene: 'full', state: 'entry', emotion: ANY, src: 'full_entry.mp4' },
      { scene: 'full', state: 'wave_hello', emotion: ANY, src: 'full_wave_hello.mp4' },
      { scene: 'full', state: 'jump_cheer', emotion: ANY, src: 'full_jump_cheer.mp4' },
    ],
  },
  broken: {
    format: FORMAT,
    name: 'broken',
    desc: '故意写错的示例：用来确认校验面逐条报错',
    prompts: { style: '3d' },
    base: { front: '../shared/base_front.webp', top: 'base_top.webp' },
    scenes: ['avatar', 'full', 'full', 'poster'],
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: '../shared/avatar.webp' },
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'avatar.webp' },
      { scene: 'full', state: 'idle', emotion: 'calm', src: 'full_idle.mp4', loop: true, prompt: 'x' },
      { scene: 'full', state: 'idle', emotion: 'happy', src: 'https://cdn.example.com/hero' },
      { scene: 'full', state: 'wave', emotion: ANY, src: 'full_wave.webp', alpha: 'full_wave_alpha.mp4' },
      { scene: 'half', state: 'idle', emotion: 'calm', src: 'half.webp' },
      { scene: 'poster', state: 'show', emotion: ANY, src: 'poster.webp' },
    ],
  },
}

export const sampleIds = () => Object.keys(SAMPLES)
