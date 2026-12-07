# Coloca o B-Flow no menu "Compartilhar" do Android (fotos e PDFs de comprovantes).
# Rodado pelo Codemagic depois de "npx cap add android".
import sys

path = sys.argv[1] if len(sys.argv) > 1 else 'android/app/src/main/AndroidManifest.xml'
with open(path, encoding='utf-8') as f:
    xml = f.read()

marker = 'android.intent.action.SEND"'
if marker in xml:
    print('Share target já configurado')
    sys.exit(0)

filters = '''
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="application/pdf" />
            </intent-filter>
'''

idx = xml.find('</activity>')
if idx == -1:
    sys.exit('AndroidManifest sem <activity>')
xml = xml[:idx] + filters + '        ' + xml[idx:]
with open(path, 'w', encoding='utf-8') as f:
    f.write(xml)
print('Share target adicionado ao AndroidManifest')
