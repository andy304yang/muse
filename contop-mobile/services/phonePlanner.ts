/** Phone-only planning: never sends personal calendar data to the computer/model. */
export type PhoneTarget = 'reminder' | 'event';
export type DailyReport = { id: string; title: string; body: string; created_at: number };
export type PhoneItem = { title: string; notes: string; key: string };
export type PhonePlan = { target: PhoneTarget; items: PhoneItem[]; date: string; time: string; source: string };
export function isPhoneRequest(text: string) {
  return /提醒事项|手机提醒|苹果日历|手机日历|加入日历|添加日历|创建日程/.test(text);
}
export function pendingItems(report: DailyReport): PhoneItem[] {
  const items: PhoneItem[] = [];
  let pending = false;
  for (const raw of report.body.split('\n')) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) { pending = /^#{1,6}\s*待办/.test(line); continue; }
    if (!pending) continue;
    const match = line.match(/^\d+[.、]\s+(?:\*\*)?(.+?)(?:\*\*)?$/);
    if (match) {
      const title = match[1].replace(/\*\*/g, '').trim();
      if (title && !items.some(item => item.title === title)) items.push({title,notes:'',key:`${report.id}:${title}`});
    } else if (items.length && line) items[items.length-1].notes += line + '\n';
  }
  return items.map(item => ({...item,notes:`来源：${report.title}\n${item.notes}`}));
}
const pad = (n: number) => String(n).padStart(2,'0');
export const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
function chineseNumber(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const digits: Record<string,number> = {'零':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
  if (s.includes('十')) { const [a,b]=s.split('十'); return (a?digits[a]:1)*10+(b?digits[b]:0); }
  return digits[s] ?? NaN;
}
export function parsePhoneTime(text: string, now = new Date()): {date:string;time:string} {
  const date = new Date(now);
  let dateText = '';
  const exact = text.match(/(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?/);
  if (exact) dateText = `${exact[1]}-${pad(+exact[2])}-${pad(+exact[3])}`;
  else if (/今天|明天|后天/.test(text)) { date.setDate(date.getDate()+(/后天/.test(text)?2:/明天/.test(text)?1:0)); dateText=localDate(date); }
  const hm = text.match(/(凌晨|早上|上午|中午|下午|晚上)?\s*([\d零一二两三四五六七八九十]+)(?:[:：]([0-5]\d)|[点时](半|[\d零一二两三四五六七八九十]+分?)?)/);
  if (!hm) return {date:dateText,time:''};
  let h=chineseNumber(hm[2]); const m=hm[3]?+hm[3]:hm[4]==='半'?30:hm[4]?chineseNumber(hm[4].replace('分','')):0;
  if (/下午|晚上/.test(hm[1]??'')&&h<12)h+=12;
  if(hm[1]==='中午'&&h<11)h+=12;
  if(hm[1]==='凌晨'&&h===12)h=0;
  // An unqualified 1–12 点 is ambiguous; leave it for the preview to resolve.
  if (!hm[1] && !hm[3] && h<=12) return {date:dateText,time:''};
  return {date:dateText,time:h<24&&m<60?`${pad(h)}:${pad(m)}`:''};
}
export function planFromChat(text: string, reports: DailyReport[], now = new Date()): PhonePlan {
  const target: PhoneTarget = /日历|日程/.test(text) ? 'event' : 'reminder';
  const when=parsePhoneTime(text,now);
  if (/日报|未完成|没完成|未做|没做/.test(text)) {
    const report=[...reports].sort((a,b)=>b.created_at-a.created_at)[0];
    if(!report)throw new Error('还没有同步到日报。请先打开云端电脑聊天，等日报显示后重试。');
    const items=pendingItems(report);
    if(!items.length)throw new Error('这份日报没有可识别的待办事项，没有导入已完成或待确认内容。');
    return {target,items,...when,source:`${report.title} · ${new Date(report.created_at*1000).toLocaleString('zh-CN')}`};
  }
  // Keep the original request editable instead of inventing a task title.
  return {target,items:[{title:text,notes:'来自 Jerry 聊天',key:text}],...when,source:'聊天指令（可编辑标题）'};
}
export function normalizePhoneTime(value:string):string {
  const text=value.replace(/\s/g,'').replace(/：/g,':');
  return /^\d{4}$/.test(text)?`${text.slice(0,2)}:${text.slice(2)}`:text;
}
export function validatedPhoneDate(date: string,time: string,now=new Date()): Date {
  date=date.trim();time=normalizePhoneTime(time);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{2}:\d{2}$/.test(time))throw new Error('请填写日期 YYYY-MM-DD 和时间 HH:mm（24 小时制）。');
  const [y,m,d]=date.split('-').map(Number),[h,min]=time.split(':').map(Number);
  const result=new Date(y,m-1,d,h,min);
  if(result.getFullYear()!==y||result.getMonth()!==m-1||result.getDate()!==d||h>23||min>59)throw new Error('日期或时间无效，请检查。');
  if(result.getTime()<=now.getTime())throw new Error('提醒时间已过去，请选择未来的时间。');
  return result;
}
