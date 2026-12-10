/** What the agent can do with BigEye. */
import type { Service } from './service.ts'
import type { Source } from './source.ts'
import type { Point } from './store.ts'

const clock = (s: number) => `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export interface Tool { name: string; title: string; kind: 'read' | 'edit'; description: string; parameters: unknown; execute(a: any): Promise<unknown> }

const str = (description: string) => ({ type: 'string', description })
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, required })
const POINTS = { type: 'array', items: { type: 'string' }, description: '要盯的事，每条一句看得见的情况，如「有人走到门口」「红色的车开过」。只用在这一个画面或视频上。' }

export function tools(v: Service): Tool[] {
  const told = (points: Point[]) => points.map(p => ({ id: p.id, text: p.text, on: p.on, level: p.level }))
  const status = () => {
    const s = v.state(Date.now())
    return {
      ready: s.setup.ready, ...(s.setup.ready ? {} : { next: '请用户打开侧栏「BigEye」点「一键准备」' }),
      record: { before: s.settings.pre, after: s.settings.post, folder: s.settings.saveDir },
      ...(s.watch ? { watching: { source: s.watch.source.title, points: told(s.watch.points), state: s.watch.state, ...(s.watch.error ? { error: s.watch.error } : {}), happening: s.watch.points.filter(p => s.watch!.happening.includes(p.id)).map(p => p.text) } } : {}),
      ...(s.scan ? { reading: { file: s.scan.path, points: told(s.scan.points), state: s.scan.state, percent: Math.round(s.scan.progress.all * 100), firstPassPercent: Math.round(s.scan.progress.first * 100), ...(s.scan.error ? { error: s.scan.error } : {}), found: s.scan.hits.map(h => ({ what: s.scan!.points.find(p => p.id === h.pointId)?.text, from: clock(h.from), to: clock(h.to), fromSeconds: h.from, toSeconds: h.to, sure: h.best })) } } : {}),
      mayClickAndType: s.settings.hands,
      actions: s.actions.map(a => ({ id: a.id, name: a.name, on: a.on, remembered: a.kept, when: a.when, ...(a.target ? { target: a.target } : {}), does: a.does, timesDone: a.runs, ...(a.last ? { last: a.last } : {}) })),
      clips: s.clips.slice(0, 20).map(c => ({ what: c.names, when: new Date(c.at).toLocaleString('zh-CN'), source: c.source, state: c.state, ...(c.file ? { file: c.file } : {}) })),
    }
  }
  return [
    { name: 'bigeye_status', title: '看 BigEye', kind: 'read', description: 'BigEye 现在的情况：在盯什么、正在看哪一路画面、录到了哪些、视频扫读找到了哪些片段（起止时间、把握）。', parameters: obj({}), execute: async () => status() },
    { name: 'bigeye_watch', title: '开始监看', kind: 'edit', description: '开始盯一路实时画面，要盯的事一发生就自动录下前后一段存成视频。source：camera 摄像头、screen 整个屏幕、window 某个应用的窗口（给 app）、push 等 OBS 推流、url 网络地址（直播间网页、RTSP 摄像头、m3u8/flv）。', parameters: obj({ source: { type: 'string', enum: ['camera', 'screen', 'window', 'push', 'url'] }, url: str('source 为 url 时的地址'), app: str('source 为 window 时，应用或窗口的名字，如「微信」「魔兽世界」'), points: POINTS, before: { type: 'number', description: '录触发前多少秒，最多 3600' }, after: { type: 'number', description: '录触发后多少秒，最多 3600' } }, ['source']), async execute(a) {
      v.settings({ pre: a.before, post: a.after })
      let s: Source = { kind: a.source, value: a.url ?? '', title: a.url ?? 'OBS 推流' }
      if (a.source === 'camera' || a.source === 'screen') {
        const d = (await v.devices()).find(x => x.kind === a.source)
        if (!d) throw new Error(a.source === 'camera' ? '没有找到摄像头' : '录不了屏幕')
        s = { kind: a.source, value: d.id, title: d.name }
      }
      if (a.source === 'window') {
        const l = await v.windows()
        if (!l.allowed) throw new Error(l.supported ? '要先在系统设置里允许 DSH 录制屏幕，再试一次' : '目前只支持 Mac')
        const q = String(a.app ?? '').trim().toLowerCase(), w = q && l.windows.find(x => x.app.toLowerCase() === q) || q && l.windows.find(x => `${x.app} ${x.title}`.toLowerCase().includes(q))
        if (!w) throw new Error(`没找到这个窗口。现在开着的有：${[...new Set(l.windows.map(x => x.app))].join('、')}`)
        s = { kind: 'window', value: w.id, title: w.app }
      }
      await v.start(s, a.points)
      return status()
    } },
    { name: 'bigeye_find', title: '找东西在哪', kind: 'read', description: '在正在盯的画面里找一样东西，返回它的位置：[左, 上, 右, 下]，以画面的千分之一为单位；没有就是 null。要先用 bigeye_watch 盯着一路画面。', parameters: obj({ thing: str('找什么，如「鱼漂」「确定按钮」') }, ['thing']), execute: async a => v.find(a.thing) },
    { name: 'bigeye_action', title: '发生时做一个操作', kind: 'edit', description: `用户说“当……的时候，就帮我……”时用：看到某件事就自动点鼠标、按键、输入。做成一次就记住，以后直接照做，不用再经过你。
步骤：① 用 bigeye_watch 盯着那个应用的窗口（window），或屏幕（screen），要点鼠标就只能是这两种；② op=add 建动作；③ op=try 试一次，把结果告诉用户、问对不对；④ 对了就 op=remember 记住，不对就 remove 再建。已经记住的动作在 bigeye_status 的 actions 里，用户再提起时 op=on / off 就行。
- when：看得见的情况，一句话，如「鱼漂抖动」。target：点的是什么，如「鱼漂」，每次现找位置。
- quick=true：反应要快（动一下就要点）时用：先由模型找到 target，再紧盯那一小块，一动就做，反应约 0.1 秒，但看不懂内容；不加就是模型每秒看一次，看得懂，反应约 1–4 秒。
- steps：click（button、times，不给 at 就点 target；at 是画面千分之一的固定位置）、key（如 space、cmd+shift+4）、type、wait、open（网址或应用名）。
- check：成功后该看到什么，如「鱼漂不见了」；看到了就自动记住。gap：两次之间至少几秒。
操作是在后台直接交给那个应用的：不动用户的鼠标，不切窗口，不影响用户做别的事；所以尽量盯应用窗口而不是整个屏幕。这一场只记看到了什么、做了什么，不录像。个别应用（多是游戏）不理后台的点击，试一次没反应就如实告诉用户。
mayClickAndType 为 false 时，请用户自己在 BigEye 里打开「允许操作鼠标键盘」，你不能代开。
不要用它付款、转账、发消息、删除东西，或过人机验证（图形验证码、滑块等）：这些只提醒用户，由用户自己来。联网游戏大多禁止自动操作，用户要用在游戏里时提醒一句可能封号。`, parameters: obj({ op: { type: 'string', enum: ['add', 'try', 'remember', 'on', 'off', 'remove'] }, id: str('动作的 id 或名字（add 以外都要）'), name: str('给动作起个短名字，如「钓鱼收竿」'), when: str('什么情况'), target: str('点的是什么'), quick: { type: 'boolean' }, steps: { type: 'array', items: { type: 'object', properties: { do: { type: 'string', enum: ['click', 'key', 'type', 'wait', 'open'] }, button: { type: 'string', enum: ['left', 'right'] }, times: { type: 'number', enum: [1, 2] }, at: { type: 'array', items: { type: 'number' } }, keys: { type: 'string' }, text: { type: 'string' }, seconds: { type: 'number' }, what: { type: 'string' } }, required: ['do'] } }, check: str('成功后该看到什么'), gap: { type: 'number' } }, ['op']), async execute(a) {
      const r = a.op === 'remember' ? await v.action({ op: 'set', id: a.id, kept: true, on: true }) : a.op === 'on' || a.op === 'off' ? await v.action({ op: 'set', id: a.id, on: a.op === 'on' }) : await v.action(a)
      return { ...(r as object), mayClickAndType: v.store.data.settings.hands }
    } },
    { name: 'bigeye_scan', title: '扫读视频', kind: 'edit', description: '不播放，快速从头到尾看一个视频文件，找出要盯的事出现在哪些时间。开始后马上返回，用 bigeye_status 看进度和结果（先粗后细，边看边出）。', parameters: obj({ file: str('视频文件的完整路径，或网页视频的地址'), points: POINTS }, ['file']), async execute(a) {
      if (/^https?:/i.test(a.file)) await v.start({ kind: 'url', value: a.file, title: a.file }, a.points)
      else v.openFile(a.file, undefined, false, a.points)
      return status()
    } },
    { name: 'bigeye_points', title: '改要盯的事', kind: 'edit', description: '加、改、删要盯的事。每个画面、每个视频各有各的：of 说是正在盯的画面（watch）还是打开的视频（scan）。level：loose 灵敏（宁可多录）、normal 适中、strict 严格（少误报）。', parameters: obj({ of: { type: 'string', enum: ['watch', 'scan'] }, op: { type: 'string', enum: ['add', 'set', 'remove'] }, id: str('改或删哪一条（bigeye_status 里的 id）'), text: str('一句看得见的情况'), level: { type: 'string', enum: ['loose', 'normal', 'strict'] }, on: { type: 'boolean' } }, ['op']), execute: async a => ({ points: v.points(a) }) },
    { name: 'bigeye_cut', title: '导出片段', kind: 'edit', description: '把扫读找到的片段剪出来存成视频（前后各留设定的时长）。不给起止就导出全部。', parameters: obj({ from: { type: 'number', description: '起点，秒' }, to: { type: 'number', description: '终点，秒' } }), execute: async a => ({ files: await v.cut(a) }) },
    { name: 'bigeye_stop', title: '暂停或结束', kind: 'edit', description: 'watch：盯完了，结束这一场（正在录的会存好，之后还能回看）。pause：歇一会儿，画面还在但不看不录。resume：接着盯。again：把结束的那一场再盯一次。scan：停止扫读视频。', parameters: obj({ what: { type: 'string', enum: ['watch', 'pause', 'resume', 'again', 'scan'] } }, ['what']), execute: async a => { if (a.what === 'scan') v.scan?.pause(); else if (a.what === 'pause') v.pause(); else if (a.what === 'resume') v.resume(); else if (a.what === 'again') await v.again(); else await v.stop(); return status() } },
  ]
}
