import React from 'react';
import {render,screen,fireEvent,waitFor} from '@testing-library/react-native';
import PhonePlanner from './PhonePlanner';
import {phoneCalendars,savePhoneItems} from '../services/phoneCalendar';
jest.mock('../services/phoneCalendar',()=>({phonePermission:jest.fn(),phoneCalendars:jest.fn(),savePhoneItems:jest.fn()}));
const plan={target:'reminder' as const,items:[{title:'核对接口',notes:'来源',key:'1'},{title:'交付看板',notes:'来源',key:'2'}],date:'2099-10-29',time:'09:00',source:'每日工作对账'};
beforeEach(()=>{jest.clearAllMocks();(phoneCalendars as jest.Mock).mockResolvedValue([{id:'list',title:'工作'}]);(savePhoneItems as jest.Mock).mockResolvedValue([{title:'核对接口',status:'saved'}]);});
test('preview does not request permission or write until user actions; deselected items excluded',async()=>{const close=jest.fn(),result=jest.fn();render(<PhonePlanner plan={plan} onClose={close} onResult={result}/>);expect(phoneCalendars).not.toHaveBeenCalled();expect(savePhoneItems).not.toHaveBeenCalled();fireEvent.press(screen.getByLabelText('选择交付看板'));fireEvent.press(screen.getByText('授权并选择保存位置'));await screen.findByText('● 工作');fireEvent.press(screen.getByText('确认添加 1 项'));await waitFor(()=>expect(close).toHaveBeenCalled());expect(savePhoneItems).toHaveBeenCalledWith('reminder',[plan.items[0]],'list',expect.any(Date),30);expect(result).toHaveBeenCalledWith(expect.stringContaining('新增 1 项'));});
test('invalid time remains visible and prevents native write',async()=>{render(<PhonePlanner plan={{...plan,time:''}} onClose={jest.fn()} onResult={jest.fn()}/>);fireEvent.press(screen.getByText('授权并选择保存位置'));await screen.findByText('● 工作');fireEvent.press(screen.getByText('确认添加 2 项'));await screen.findByText(/请填写日期/);expect(savePhoneItems).not.toHaveBeenCalled();});
