from types import SimpleNamespace
from unittest.mock import AsyncMock
import asyncio
import httpx
import pytest
from fastapi import FastAPI
from core import pairing, pairing_code, relay

@pytest.fixture
async def client(monkeypatch):
    token = SimpleNamespace(token='12345678-1234-1234-1234-123456789abc', connection_type='permanent', dtls_fingerprint='AB:CD', expires_at=__import__('datetime').datetime(2030,1,1))
    monkeypatch.setattr(pairing_code, '_pending', None)
    monkeypatch.setattr(pairing, 'get_active_token_string', lambda:token.token)
    monkeypatch.setattr(pairing, 'validate_token', AsyncMock(return_value=token))
    monkeypatch.setattr(pairing, 'generate_token', AsyncMock(side_effect=AssertionError('Must preserve old pairing')))
    monkeypatch.setattr(pairing, 'get_stun_config', lambda:{'ice_servers':[]})
    monkeypatch.setattr(pairing, '_get_local_ip', lambda:'192.168.1.2')
    monkeypatch.setattr(relay, 'load_relay_config', lambda:{'signaling_url':'wss://relay.example/ws/signaling'})
    app=FastAPI();app.include_router(pairing_code.router);app.add_api_route('/redeem',pairing_code.redeem_code,methods=['POST'])
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as c:yield c

async def test_existing_pairing_one_use_no_model_secrets(client):
    issued=(await client.post('/api/pairing-code')).json()
    assert len(issued['code'])==8 and issued['code'].isdigit()
    response=await client.post('/redeem',json={'code':issued['code']})
    assert response.status_code==200
    assert response.json()['token']=='12345678-1234-1234-1234-123456789abc'
    assert not any('api_key' in k for k in response.json())
    assert (await client.post('/redeem',json={'code':issued['code']})).status_code==410

async def test_expiry_and_guess_budget(client):
    code=(await client.post('/api/pairing-code')).json()['code']
    wrong='00000000' if code!='00000000' else '11111111'
    for _ in range(20):assert (await client.post('/redeem',json={'code':wrong})).status_code==400
    assert (await client.post('/redeem',json={'code':code})).status_code==410
    code=(await client.post('/api/pairing-code')).json()['code']
    pairing_code._pending['expires']=0
    assert (await client.post('/redeem',json={'code':code})).status_code==410

async def test_concurrent_redemption_and_regeneration(client):
    old=(await client.post('/api/pairing-code')).json()['code']
    new=(await client.post('/api/pairing-code')).json()['code']
    if old!=new: assert (await client.post('/redeem',json={'code':old})).status_code==400
    responses=await asyncio.gather(*(client.post('/redeem',json={'code':new}) for _ in range(2)))
    assert sorted(r.status_code for r in responses)==[200,410]

async def test_malformed_input_bounded(client):
    assert (await client.post('/redeem',json={'code':['12345678']})).status_code==400
    assert (await client.post('/redeem',content='x'*129)).status_code==400
