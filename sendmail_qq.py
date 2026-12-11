# -*- coding: utf-8 -*-
"""
用 QQ 邮箱 SMTP 把手机版生词本发送到指定邮箱
用法: python sendmail_qq.py 授权码 [收件邮箱]
授权码获取（手机上操作）: QQ邮箱 -> 设置 -> 账户与安全 -> POP3/SMTP服务 -> 开启 -> 获取授权码(16位)
"""
import smtplib
import ssl
import sys
import os
from pathlib import Path
from email.header import Header
from email.mime.application import MIMEApplication
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

if len(sys.argv) < 2:
    print('usage: python sendmail_qq.py <16位授权码> [收件邮箱，默认发给自己]')
    sys.exit(1)

USER = os.environ.get('WORDBOOK_SMTP_USER', '').strip()
if not USER:
    raise SystemExit('请先设置环境变量 WORDBOOK_SMTP_USER 为自己的 QQ 邮箱')
PWD = sys.argv[1].strip()
TO = sys.argv[2].strip() if len(sys.argv) > 2 else USER
PATH = Path(__file__).resolve().parent / '六级生词本-手机版.html'

msg = MIMEMultipart()
msg['From'] = USER
msg['To'] = TO
msg['Subject'] = Header('六级生词本·手机版（词库快照备份）', 'utf-8')
body = ('这是「六级生词本」手机离线版。\n\n'
        '用法：下载附件备份。iPhone 请使用自行部署的 iOS 网页版。\n'
        '功能：看词回忆 / 例句挖空 / 易混辨析三种复习、生词本自测、发音、排期。\n'
        '复习后记得在「进度导出」生成进度码发回电脑合并。\n\n'
        f'词库快照时间见文件内顶部标注。\n')
msg.attach(MIMEText(body, 'plain', 'utf-8'))
with open(PATH, 'rb') as f:
    att = MIMEApplication(f.read())
att.add_header('Content-Disposition', 'attachment',
               filename=('utf-8', '', '六级生词本-手机版.html'))
msg.attach(att)

ctx = ssl.create_default_context()
s = smtplib.SMTP_SSL('smtp.qq.com', 465, timeout=30, context=ctx)
s.login(USER, PWD)
s.send_message(msg)
s.quit()
print('SENT to', TO)
