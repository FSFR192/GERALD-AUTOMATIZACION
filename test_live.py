import urllib.request
import urllib.parse
import json
import uuid

base = 'https://gerald-automatizacion.vercel.app'

print("--- 1. Testing GET /demo/estado ---")
try:
    r = urllib.request.urlopen(f'{base}/demo/estado')
    print('Demo estado:', r.status, r.read().decode())
except Exception as e:
    print('Demo estado ERROR:', e)
    if hasattr(e, 'read'):
        print(e.read().decode())

print("\n--- 2. Testing POST /demo/sesion ---")
token = None
try:
    req = urllib.request.Request(
        f'{base}/demo/sesion',
        data=json.dumps({'rol': 'cliente', 'id': 'C-ENTEL-PE'}).encode(),
        headers={'Content-Type': 'application/json'}
    )
    r = urllib.request.urlopen(req)
    sesion = json.loads(r.read().decode())
    print('Demo sesion OK, token len:', len(sesion.get('token', '')))
    token = sesion.get('token')
except Exception as e:
    print('Demo sesion ERROR:', e)
    if hasattr(e, 'read'):
        print('Cuerpo error:', e.read().decode())

print("\n--- 3. Testing POST /pedidos ---")
if token:
    try:
        boundary = '----WebKitFormBoundary' + uuid.uuid4().hex
        datos = json.dumps({'lineas': [{'prenda': 'polo', 'talla': 'M', 'color': 'azul', 'cantidad': 10}], 'cliente_id': 'C-ENTEL-PE'})
        
        # Valid PNG header so magic bytes validation succeeds
        png_header = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82'
        
        body = bytearray()
        body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="datos"\r\n\r\n{datos}\r\n'.encode('utf-8'))
        body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="archivo"; filename="boceto.png"\r\nContent-Type: image/png\r\n\r\n'.encode('utf-8'))
        body.extend(png_header)
        body.extend(f'\r\n--{boundary}--\r\n'.encode('utf-8'))

        req = urllib.request.Request(
            f'{base}/pedidos',
            data=bytes(body),
            headers={
                'Authorization': f'Bearer {token}',
                'Content-Type': f'multipart/form-data; boundary={boundary}'
            }
        )
        r = urllib.request.urlopen(req)
        print('Crear pedido status:', r.status, r.read().decode())
    except Exception as e:
        print('Crear pedido ERROR:', e)
        if hasattr(e, 'read'):
            print('Cuerpo error:', e.read().decode())
