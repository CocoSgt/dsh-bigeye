/** What the agent can do with BigEye. */
import type { Service } from './service.ts'
import type { Source } from './source.ts'

const clock = (s: number) => `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export interface Tool { name: string; title: string; kind: 'read' | 'edit'; description: string; parameters: unknown; execute(a: any): Promise<unknown> }

const str = (description: string) => ({ type: 'string', description })
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, required })
const POINTS = { type: 'array', items: { type: 'string' }, description: '要盯的事，每条一句看得见的情况，如「有人走到门口」「红色的车开过」。会加到已有的后面。' }

export function tools(v: Service): Tool[] {
  const add = (points?: string[]) => { for (const p of points ?? []) v.store.add(p) }
  const status = () => {
    const s = v.state(Date.now())
    return {
      ready: s.setup.ready, ...(s.setup.ready ? {} : { next: '请用户打开侧栏「BigEye」点「一键准备」' }),
      points: s.points.map(p => ({ id: p.id, text: p.text, on: p.on, level: p.level })),
      record: { before: s.settings.pre, after: s.settings.post, folder: s.settings.saveDir },
      ...(s.watch ? { watching: { source: s.watch.source.title, state: s.watch.state, ...(s.watch.error ? { error: s.watch.error } : {}), happening: s.points.filter(p => s.watch!.happening.includes(p.id)).map(p => p.text) } } : {}),
      ...(s.scan ? { reading: { file: s.scan.path, state: s.scan.state, percent: Math.round(s.scan.progress.all * 100), firstPassPercent: Math.round(s.scan.progress.first * 100), ...(s.scan.error ? { error: s.scan.error } : {}), found: s.scan.hits.map(h => ({ what: s.points.find(p => p.id === h.pointId)?.text, from: clock(h.from), to: clock(h.to), fromSeconds: h.from, toSeconds: h.to, sure: h.best })) } } : {}),
      clips: s.clips.slice(0, 20).map(c => ({ what: c.names, when: new Date(c.at).toLocaleString('zh-CN'), source: c.source, state: c.state, ...(c.file ? { file: c.file } : {}) })),
    }
  }
  return [
    { name: 'bigeye_status', title: '看 BigEye', kind: 'read', description: 'BigEye 现在的情况：在盯什么、正在看哪一路画面、录到了哪些、视频扫读找到了哪些片段（起止时间、把握）。', parameters: obj({}), execute: async () => status() },
    { name: 'bigeye_watch', title: '开始监看', kind: 'edit', description: '开始盯一路实时画面，要盯的事一发生就自动录下前后一段存成视频。source：camera 摄像头、screen 屏幕、push 等 OBS 推流、url 网络地址（直播间网页、RTSP 摄像头、m3u8/flv）。', parameters: obj({ source: { type: 'string', enum: ['camera', 'screen', 'push', 'url'] }, url: str('source 为 url 时的地址'), points: POINTS, before: { type: 'number', description: '录触发前多少秒，最多 3600' }, after: { type: 'number', description: '录触发后多少秒，最多 3600' } }, ['source']), async execute(a) {
      add(a.points)
      v.settings({ pre: a.before, post: a.after })
      let s: Source = { kind: a.source, value: a.url ?? '', title: a.url ?? 'OBS 推流' }
      if (a.source === 'camera' || a.source === 'screen') {
        const d = (await v.devices()).find(x => x.kind === a.source)
        if (!d) throw new Error(a.source === 'camera' ? '没有找到摄像头' : '录不了屏幕')
        s = { kind: a.source, value: d.id, title: d.name }
      }
      await v.start(s)
      return status()
    } },
    { name: 'bigeye_scan', title: '扫读视频', kind: 'edit', description: '不播放，快速从头到尾看一个视频文件，找出要盯的事出现在哪些时间。开始后马上返回，用 bigeye_status 看进度和结果（先粗后细，边看边出）。', parameters: obj({ file: str('视频文件的完整路径，或网页视频的地址'), points: POINTS }, ['file']), async execute(a) {
      add(a.points)
      if (/^https?:/i.test(a.file)) await v.start({ kind: 'url', value: a.file, title: a.file })
      else v.openFile(a.file)
      return status()
    } },
    { name: 'bigeye_points', title: '改要盯的事', kind: 'edit', description: '加、改、删要盯的事。level：loose 灵敏（宁可多录）、normal 适中、strict 严格（少误报）。', parameters: obj({ op: { type: 'string', enum: ['add', 'set', 'remove'] }, id: str('改或删哪一条（bigeye_status 里的 id）'), text: str('一句看得见的情况'), level: { type: 'string', enum: ['loose', 'normal', 'strict'] }, on: { type: 'boolean' } }, ['op']), execute: async a => ({ points: v.points(a) }) },
    { name: 'bigeye_cut', title: '导出片段', kind: 'edit', description: '把扫读找到的片段剪出来存成视频（前后各留设定的时长）。不给起止就导出全部。', parameters: obj({ from: { type: 'number', description: '起点，秒' }, to: { type: 'number', description: '终点，秒' } }), execute: async a => ({ files: await v.cut(a) }) },
    { name: 'bigeye_stop', title: '停止监看', kind: 'edit', description: '停止监看（正在录的会存好），或停止扫读。', parameters: obj({ what: { type: 'string', enum: ['watch', 'scan'] } }, ['what']), execute: async a => { if (a.what === 'scan') v.scan?.pause(); else await v.stop(); return status() } },
  ]
}
