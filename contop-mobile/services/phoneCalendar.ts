import * as Calendar from 'expo-calendar';
import { Platform } from 'react-native';
import type { PhoneItem, PhoneTarget } from './phonePlanner';
export async function phonePermission(target: PhoneTarget, request=false) {
  if(Platform.OS!=='ios') throw new Error('此功能目前支持 iPhone。');
  return target==='reminder'
    ? await (request?Calendar.requestRemindersPermissionsAsync():Calendar.getRemindersPermissionsAsync())
    : await (request?Calendar.requestCalendarPermissionsAsync():Calendar.getCalendarPermissionsAsync());
}
export async function phoneCalendars(target:PhoneTarget) {
  const permission=await phonePermission(target,true);
  if(!permission.granted)throw new Error('尚未授权，请在 iPhone 设置 → App → jerry助手中允许访问，再重试。');
  return (await Calendar.getCalendarsAsync(target==='reminder'?Calendar.EntityTypes.REMINDER:Calendar.EntityTypes.EVENT)).filter(c=>c.allowsModifications);
}
// Stable source marker closes the save-before-receipt crash window. No existing items are overwritten.
export function phoneMarker(target:PhoneTarget,item:PhoneItem) { return `[Jerry:${target}:${encodeURIComponent(item.key)}]`; }
let writing=false;
export async function savePhoneItems(target:PhoneTarget,items:PhoneItem[],calendarId:string,when:Date,duration=30) {
  if(writing)throw new Error('正在保存，请稍候。');
  if(!items.length||!calendarId||!Number.isFinite(when.getTime())||when.getTime()<=Date.now())throw new Error('请先选择事项、目标列表和未来的时间。');
  writing=true;
  try {
    const permission=await phonePermission(target);
    if(!permission.granted)throw new Error('权限已关闭，请重新连接。');
    const calendars=await Calendar.getCalendarsAsync(target==='reminder'?Calendar.EntityTypes.REMINDER:Calendar.EntityTypes.EVENT);
    if(!calendars.some(c=>c.id===calendarId&&c.allowsModifications))throw new Error('目标列表不可写，请重新选择。');
    const existing: {id?:string;notes?:string}[] = target==='reminder'
      ? await Calendar.getRemindersAsync([calendarId],null,null,null)
      : await Calendar.getEventsAsync([calendarId],new Date(when.getTime()-86400000),new Date(when.getTime()+86400000));
    const result:{title:string;status:'saved'|'existing'|'failed';error?:string}[]=[];
    for(const item of items) {
      const marker=phoneMarker(target,item);
      if(existing.some(e=>e.notes?.includes(marker))){result.push({title:item.title,status:'existing'});continue;}
      try {
        const details={title:item.title,notes:`${item.notes}\n${marker}`,alarms:[{absoluteDate:when.toISOString()}]};
        const id=target==='reminder'
          ? await Calendar.createReminderAsync(calendarId,{...details,startDate:when,dueDate:when,allDay:false})
          : await Calendar.createEventAsync(calendarId,{...details,startDate:when,endDate:new Date(when.getTime()+duration*60000),allDay:false});
        const read=target==='reminder'?await Calendar.getReminderAsync(id):await Calendar.getEventAsync(id);
        if(!read?.id||read.title!==item.title||!read.notes?.includes(marker))throw new Error('写入后核对失败，请重试核对。');
        const savedTime=target==='reminder'?(read as Calendar.Reminder).dueDate:read.startDate;
        const alarmOk=read.alarms?.some(a=>a.absoluteDate&&Math.abs(new Date(a.absoluteDate).getTime()-when.getTime())<1000);
        if(!savedTime||Math.abs(new Date(savedTime).getTime()-when.getTime())>=1000||!alarmOk)throw new Error('事项已写入，但提醒时间核对失败，请在系统 App 中检查。');
        existing.push(read);
        result.push({title:item.title,status:'saved'});
      } catch(e) {result.push({title:item.title,status:'failed',error:e instanceof Error?e.message:'保存失败'});}
    }
    return result;
  } finally {writing=false;}
}
