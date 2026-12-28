# คู่มือการติดตั้งและส่งมอบระบบให้ผู้ใช้งาน สำหรับฝ่าย IT โรงพยาบาล
## Sidebar Doctor Assistant & Companion (LP-Sidebar-Assistant)

> **เวอร์ชันระบบ:** 1.0 (Build 20261109.01)  
> **กลุ่มเป้าหมาย:** เจ้าหน้าที่ IT, นักวิชาการคอมพิวเตอร์, ผู้ดูแลระบบเครือข่าย และผู้ดูแลฐานข้อมูล (DBA) ของโรงพยาบาล  
> **ขอบเขตคู่มือ:** ครอบคลุมตั้งแต่การเตรียมบัญชีฐานข้อมูล HOSxP แบบ Read-Only, การติดตั้ง Server, การตั้งค่า Setup Wizard, **การติดตั้งและกระจายโปรแกรมให้ผู้ใช้งานตามห้องตรวจ (Workstation Rollout)** ไปจนถึงการดูแลรักษาและแก้ไขปัญหา

---

## สารบัญ
1. [ภาพรวมสถาปัตยกรรมและความปลอดภัย (Zero-Write & PDPA)](#1-ภาพรวมสถาปัตยกรรมและความปลอดภัย)
2. [ขั้นตอนที่ 1: เตรียมความพร้อมและบัญชีฐานข้อมูล HOSxP (Read-Only)](#2-ขั้นตอนที่-1-เตรียมความพร้อมและบัญชีฐานข้อมูล-hosxp)
3. [ขั้นตอนที่ 2: ติดตั้ง Server (Linux หรือ Windows)](#3-ขั้นตอนที่-2-ติดตั้ง-server)
4. [ขั้นตอนที่ 3: ตั้งค่าระบบครั้งแรกผ่าน Setup Wizard (`/setup/`)](#4-ขั้นตอนที่-3-ตั้งค่าระบบครั้งแรกผ่าน-setup-wizard)
5. [ขั้นตอนที่ 4: การติดตั้งและกระจายโปรแกรมให้ผู้ใช้งานในห้องตรวจ (Workstation Rollout)](#5-ขั้นตอนที่-4-การติดตั้งและกระจายโปรแกรมให้ผู้ใช้งานในห้องตรวจ)
6. [ขั้นตอนที่ 5: การจัดการอุปกรณ์ Audit Log สำรองข้อมูล และอัปเดต](#6-ขั้นตอนที่-5-การจัดการอุปกรณ์-audit-log-สำรองข้อมูล-และอัปเดต)
7. [การแก้ไขปัญหาที่พบบ่อยสำหรับ IT (Troubleshooting)](#7-การแก้ไขปัญหาที่พบบ่อยสำหรับ-it)
8. [Checklist ตรวจสอบความพร้อมก่อนส่งมอบให้ผู้ใช้งาน (Go-Live)](#8-checklist-ตรวจสอบความพร้อมก่อนส่งมอบให้ผู้ใช้งาน)

---

## 1. ภาพรวมสถาปัตยกรรมและความปลอดภัย

```text
[เครื่องตรวจแพทย์ (Windows)]
  ├─ โปรแกรม HOSxP
  ├─ DoctorAssistantCompanion.exe (รันใน %LOCALAPPDATA% ไม่ต้องใช้สิทธิ์ Admin)
  └─ Browser Sidebar (Chrome / Edge App Mode ชิดขวา 550px)
         │
         │ HTTP / LAN (Port 3030 ค่าเริ่มต้น)
         ▼
[Doctor Assistant Server (Linux / Windows Server)]
  ├─ Node.js Core Service (พอร์ต 3030)
  ├─ server/config.json (เก็บการตั้งค่าและรหัสผ่าน DB บน Server เท่านั้น)
  └─ server/data/audit.sqlite (Audit Log แทน HN/VN ด้วย HMAC)
         │
         │ MySQL TCP Port 3306 (SELECT-Only 100%, Pool สูงสุด 10 Connections)
         ▼
[ฐานข้อมูล HOSxP (MariaDB / MySQL)]
```

### หลักประกันความปลอดภัยสำหรับระบบโรงพยาบาล:
* **Zero-Write 100%:** ตัวระบบตรวจสอบสิทธิ์ `SHOW GRANTS` ของบัญชี MySQL ก่อนใช้งานเสมอ หากพบบัญชีที่มีสิทธิ์เขียน (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `CREATE`, `ALTER`) หรือ `WITH GRANT OPTION` ระบบจะ**ปฏิเสธการเชื่อมต่อทันที**
* **ไม่ชนกับเว็บเซิร์ฟเวอร์เดิม:** ทำงานบนพอร์ต `3030` (ปรับเปลี่ยนได้) ไม่ใช้ Apache/IIS/PHP เดิมของโรงพยาบาล
* **PDPA Compliance:** ข้อมูลผู้ป่วยไม่ถูกส่งออกนอกเครือข่ายโรงพยาบาล, ไม่ส่งข้อมูลให้ AI ภายนอก และบันทึก Audit Log ลง `server/data/audit.sqlite` (พร้อม `audit-fallback.jsonl` กรณีฉุกเฉิน)

---

## 2. ขั้นตอนที่ 1: เตรียมความพร้อมและบัญชีฐานข้อมูล HOSxP

### 2.1 ข้อกำหนดเครื่อง Server และเครือข่าย
* **ระบบปฏิบัติการ:**
  * Linux (แนะนำ): Ubuntu 20.04/22.04/24.04 LTS, Debian 11/12, AlmaLinux 8/9, Rocky Linux 8/9
  * Windows: Windows Server 2016/2019/2022 หรือ Windows 10/11 Pro
* **Node.js:** เวอร์ชัน **22 LTS ขึ้นไป** (`>= 22.5.0` เพื่อรองรับ `node:sqlite` ในตัว)
* **ทรัพยากร Server:** RAM ว่าง ~200 MB, พื้นที่ดิสก์ ~200 MB
* **พอร์ตเครือข่าย:**
  * `TCP 3030` (Inbound): เปิดให้เครื่องตรวจแพทย์ในวง LAN เชื่อมต่อเข้ามาที่ Server
  * `TCP 3306` (Outbound): เปิดจาก Doctor Assistant Server ไปยังเครื่อง Database HOSxP (หรือ Slave/Replica DB)

### 2.2 สร้างบัญชี MySQL/MariaDB แบบ Read-Only สำหรับ DBA
รันคำสั่ง SQL ต่อไปนี้บนเครื่อง Database Server ของ HOSxP (เปลี่ยน `<IP_ของ_Assistant_Server>`, `hosxp`, และรหัสผ่านให้ตรงกับของโรงพยาบาล):

```sql
-- 1. สร้างบัญชีสำหรับระบบผู้ช่วยแพทย์ (แนะนำระบุ IP ของ Server แทน '%' เพื่อความปลอดภัย)
CREATE USER 'hos_assistant_ro'@'%' IDENTIFIED BY 'StrongReadPassword#2026';

-- 2. ให้สิทธิ์ SELECT เฉพาะฐานข้อมูล HOSxP จริงของโรงพยาบาล (เช่น hos หรือ hosxp)
GRANT SELECT ON `hosxp`.* TO 'hos_assistant_ro'@'%';

-- 3. ตรวจสอบให้แน่ใจว่าไม่มีสิทธิ์เขียนหรือส่งต่อสิทธิ์
REVOKE INSERT, UPDATE, DELETE, DROP, CREATE, ALTER, GRANT OPTION ON `hosxp`.* FROM 'hos_assistant_ro'@'%';

-- 4. โหลดสิทธิ์ใหม่และตรวจสอบ
FLUSH PRIVILEGES;
SHOW GRANTS FOR 'hos_assistant_ro'@'%';
```

> [!IMPORTANT]
> **ข้อกำหนดการตรวจสิทธิ์อัตโนมัติของระบบ:**
> * ระบบจะทดสอบสิทธิ์ `SELECT` บนตารางหลักของ HOSxP ได้แก่ `patient`, `ovst`, `doctor`, `kskdepartment`, `pttype`, `vn_stat`, `opdscreen`, `ovstdiag`, `icd101`, `opitemrece`, `drugitems`, `drugusage`, `lab_head`, `lab_order`, `lab_items` และ **`opduser`** (ใช้ตรวจรหัสผ่านเมื่อล็อกอิน Manual หรือเข้าหน้า Setup จาก LAN)
> * หากใช้ Role หรือบัญชีที่มีสิทธิ์เขียน ระบบจะไม่ยอมให้บันทึกและแจ้งรายละเอียดจาก `SHOW GRANTS` ให้ตรวจสอบทันที

---

## 3. ขั้นตอนที่ 2: ติดตั้ง Server

### กรณี A: ติดตั้งบน Linux Server (แนะนำ)
รันคำสั่งต่อไปนี้ใน Terminal ด้วยสิทธิ์ `sudo`:

```bash
cd /opt
sudo git clone https://github.com/issarapong-suya/LP-Sidebar-Assistant.git
cd LP-Sidebar-Assistant
sudo bash install.sh
```

**สคริปต์ `install.sh` จะดำเนินการให้อัตโนมัติ:**
1. ตรวจและติดตั้ง **Node.js 22 LTS** (หากยังไม่มี หรือเวอร์ชันต่ำกว่า 22)
2. ติดตั้ง Dependencies ใน `server/` (`npm install --production`)
3. สร้าง `server/data/` และกำหนดสิทธิ์ให้ Service User (`www-data` / `nobody`)
4. สร้างและเปิดใช้งาน `systemd` service ชื่อ **`doctor-assistant.service`** (ตั้ง `ALLOW_REMOTE_SETUP=true` ให้ตั้งค่าครั้งแรกจาก LAN ได้ทันที และเลือกพอร์ตว่างถัดไปให้หาก `3030` ถูกใช้อยู่)
5. เปิด Firewall (`ufw` หรือ `firewalld`) พอร์ต `3030` (หรือพอร์ตที่ใช้งาน)

คำสั่งจัดการ Service บน Linux:
```bash
sudo systemctl status doctor-assistant
sudo systemctl restart doctor-assistant
sudo journalctl -u doctor-assistant -f
```

---

### กรณี B: ติดตั้งบน Windows Server / Windows 10/11
1. ติดตั้ง **Node.js 22 LTS** จาก [nodejs.org](https://nodejs.org/) (เลือกตัวติดตั้ง 64-bit LTS)
2. ดาวน์โหลดหรือ Clone โค้ดไว้ในโฟลเดอร์ เช่น `D:\HospitalApps\LP-Sidebar-Assistant`:
   ```cmd
   cd /d D:\HospitalApps
   git clone https://github.com/issarapong-suya/LP-Sidebar-Assistant.git
   cd LP-Sidebar-Assistant
   ```
3. คลิกขวาที่ไฟล์ **`install-windows.bat`** แล้วเลือก **Run as Administrator**
   * สคริปต์จะตรวจสอบ Node.js, ติดตั้ง dependencies, สร้างกฎ Firewall พอร์ต `3030`, สตาร์ท Server และเปิดหน้า `/setup/` อัตโนมัติ
4. **ตั้งค่าให้รันเป็น Windows Service ถาวร (แนะนำสำหรับเครื่อง Server):**
   * ดาวน์โหลด [NSSM (nssm.exe)](https://nssm.cc/) วางที่ `C:\Windows\System32\`
   * เปิด PowerShell แบบ Administrator แล้วรันคำสั่ง (ปรับ Path ให้ตรงกับตำแหน่งที่วางโค้ด):
     ```powershell
     nssm install DoctorAssistantService "C:\Program Files\nodejs\node.exe" "D:\HospitalApps\LP-Sidebar-Assistant\server\server.js"
     nssm set DoctorAssistantService AppDirectory "D:\HospitalApps\LP-Sidebar-Assistant\server"
     nssm set DoctorAssistantService Description "Sidebar Doctor Assistant HOSxP Server"
     nssm set DoctorAssistantService Start SERVICE_AUTO_START
     nssm start DoctorAssistantService
     ```
   * *(หมายเหตุ: ก่อนรันเป็น Service ให้ปิดหน้าต่าง Command Prompt ของ `install-windows.bat` หรือ `start-server.bat` เดิมก่อน เพื่อไม่ให้ชนพอร์ต 3030)*

---

### กรณี C: ติดตั้ง `feat/local-ai` คู่ขนานกับระบบหลัก (Parallel AI Server Deployment)
สำหรับโรงพยาบาลที่ต้องการทดลองเปิดใช้ **Local AI (On-Premise)** และหน้าตั้งค่า `/setup/display/` บนเซิร์ฟเวอร์เดียวกับที่รันระบบหลัก (`main`) อยู่แล้ว ให้แยกโฟลเดอร์ พอร์ต และ `systemd` service ออกจากกันเพื่อไม่กระทบระบบจริง:

* **พอร์ตมาตรฐาน:** ใช้พอร์ต `3030` สำหรับการติดตั้งใหม่ทั่วไป (หากรันระบบหลักอยู่แล้วบน `3030` หรือ `3031` ให้เลือกพอร์ตว่างแยก เช่น `3032` หรือ `3040`)
* **โฟลเดอร์ติดตั้งแยก:** เช่น `/opt/doctor-assistant-ai` (แยก `server/config.json` และ `server/data/` อิสระจากระบบหลัก)
* **Systemd Service แยก:** ใช้ชื่อ **`doctor-assistant-ai.service`** แทน `doctor-assistant.service` เพื่อเริ่ม/หยุด/รีสตาร์ตได้แยกกัน
* **Local AI แบบ Optional:** หลังติดตั้งเสร็จ สามารถตั้งค่าเปิด/ปิด Local AI และเลือกโมเดลได้ที่ `http://<SERVER_IP>:<AI_PORT>/setup/ai/` และตั้งค่า Offline Google Fonts / ขนาดหน้าต่างเริ่มต้นได้ที่ `http://<SERVER_IP>:<AI_PORT>/setup/display/`

```bash
cd /opt
sudo git clone -b feat/local-ai https://github.com/issarapong-suya/LP-Sidebar-Assistant.git doctor-assistant-ai
cd doctor-assistant-ai
# ตัวอย่างระบุพอร์ตว่าง เช่น 3032 เพื่อไม่ชนกับระบบหลักบน 3030/3031
PORT=3032 sudo -E bash install.sh
# (แนะนำตั้งชื่อ systemd unit แยกเป็น doctor-assistant-ai.service และเปิด Firewall พอร์ต 3032)
```

> [!NOTE]
> สคริปต์ `update.sh` จะตรวจจับ **branch ปัจจุบัน** และชื่อ service (`doctor-assistant-ai.service` เมื่อโฟลเดอร์หรือ branch มีคำว่า `ai` หรือระบุผ่าน `SERVICE_NAME`) โดยอัตโนมัติ

---

### กรณี D (ทางเลือก): ตั้ง Reverse Proxy ด้วย Nginx / HTTPS
หากโรงพยาบาลต้องการเข้าใช้งานผ่าน Domain Name หรือ HTTPS (พอร์ต 80/443) ดูตัวอย่าง Config Nginx ได้ใน [PRODUCTION_DEPLOYMENT_GUIDE.md](PRODUCTION_DEPLOYMENT_GUIDE.md#8-การตั้งค่า-reverse-proxy) โดยต้องส่ง Header `X-Forwarded-For`, `X-Forwarded-Proto` และ `Upgrade`/`Connection`

---

## 4. ขั้นตอนที่ 3: ตั้งค่าระบบครั้งแรกผ่าน Setup Wizard

เปิดเบราว์เซอร์จากเครื่อง Server (`http://localhost:3030/setup/`) หรือจากเครื่องแอดมินในวง LAN (`http://<SERVER_IP>:3030/setup/`) แล้วทำตามลำดับทั้ง 4 ขั้นตอน:

### Step 1: ฐานข้อมูล HOSxP
* กรอก **Host / IP ฐานข้อมูล**, **Port** (ค่าเริ่มต้น `3306`), **ชื่อฐานข้อมูล** (`hos` / `hosxp`), **บัญชีฐานข้อมูล** (`hos_assistant_ro`) และ **รหัสผ่าน**
* กดปุ่ม **`ทดสอบฐานข้อมูล`** เพื่อตรวจสอบการเชื่อมต่อและยืนยันสิทธิ์ `SELECT-only` ให้ผ่านก่อน จึงจะกด **ถัดไป** ได้

### Step 2: โรงพยาบาลและเครือข่าย
* กรอก **ชื่อโรงพยาบาล** และ **รหัสสถานพยาบาล**
* **พอร์ตบริการ:** ค่าเริ่มต้น `3030`
* **วงเครือข่ายที่อนุญาต (`allowedLanSubnets`):** ระบุ IP หรือ Prefix ของวง LAN เครื่องตรวจทั้งหมดใน รพ. คั่นด้วยจุลภาค เช่น:
  ```text
  127.0.0.1, ::1, 192.168.1., 10.10.20., 172.16.
  ```
  *(ระบบรองรับรูปแบบ Prefix ลงท้ายด้วยจุด หรือ CIDR เช่น `192.168.10.0/24`)*
* **ตัวเลือกความปลอดภัย:**
  * `☑ อนุญาตให้ติดตั้งและลงทะเบียน Companion ผ่าน HTTP ภายในวง LAN (ไม่ต้องใช้ HTTPS)` — **แนะนำให้เปิดไว้** หากโรงพยาบาลใช้งานผ่าน HTTP ภายในวง LAN (ไม่มี SSL/HTTPS)
  * `☑ อนุญาตให้เข้าหน้า Setup จากเครื่องแอดมินในวง LAN (บังคับยืนยันตัวตนด้วย HOSxP Admin)` — เปิดให้ IT เข้ามาแก้ไขการตั้งค่าจากเครื่องทำงานได้ โดยหลังจากบันทึกแล้ว จะต้องล็อกอินด้วยบัญชี **HOSxP Admin** (กลุ่มสิทธิ์ที่มีคำว่า `admin`, `it`, `system`, `sys_admin` หรือชื่อผู้ใช้ `admin`, `administrator`, `sa`)

### Step 3: ตั้งค่ารายการ Lab
* **Charset ชื่อผู้ป่วย:** เลือกให้ตรงกับ `CHARACTER_SET_NAME` ของตาราง `patient` ใน HOSxP (`TIS-620 / tis620_thai_ci` หรือ `UTF-8 / utf8mb4`) เพื่อให้ค้นหาชื่อผู้ป่วยภาษาไทยได้ถูกต้อง
* **รหัส Lab Creatinine:** กรอกรหัส `lab_items_code` ของ Creatinine ใน รพ. (เช่น `155`)
* กดปุ่ม **`🪄 ค้นหาและจับคู่รหัส Lab อัตโนมัติ`** ระบบจะสแกนตาราง `lab_items` และจับคู่รหัสให้อัตโนมัติทั้ง **Creatinine, Potassium (K), Sodium (Na), BUN, SGOT/AST, SGPT/ALT, Uric Acid, LDL, Hct, Platelet, UACR** จากนั้นตรวจสอบความถูกต้องหรือเพิ่มรหัสเพิ่มเติม (คั่นด้วยจุลภาค)

### Step 4: ตรวจทานและบันทึก
* ตรวจสอบสรุปค่าฐานข้อมูล โรงพยาบาล และผลตรวจสิทธิ์ `SELECT-only` แล้วกด **บันทึกการตั้งค่า**
* ระบบจะสร้างไฟล์ `server/config.json` และพร้อมให้บริการทันที

---

## 5. ขั้นตอนที่ 4: การติดตั้งและกระจายโปรแกรมให้ผู้ใช้งานในห้องตรวจ

หลังจาก Server พร้อมแล้ว ทีม IT สามารถเลือกวิธีติดตั้งโปรแกรม **Doctor Assistant Companion** (ไอคอนพี่หมอ) ลงบนเครื่องตรวจได้ **2 วิธี** ตามความเหมาะสมของหน้างาน:

---

### วิธีที่ 1: ติดตั้งผ่านหน้าเว็บ `/install/` ที่เครื่องตรวจ (Self-Enrollment — แนะนำเมื่อติดตั้งทีละจุด/ให้จุดบริการลงเอง)

1. บนเครื่องตรวจของแพทย์/พยาบาล ให้เปิดเว็บเบราว์เซอร์ (Chrome หรือ Edge) ไปที่:
   ```text
   http://<SERVER_IP>:3030/install/
   ```
   *(กรณีพบหน้าต่างแจ้งว่า "เครือข่ายนี้ไม่ได้รับอนุญาต" ให้ดู IP ที่หน้าจอแจ้ง แล้วให้ IT เพิ่ม Prefix วง LAN นั้นใน Setup Step 2)*
2. กดปุ่ม **"⬇ ดาวน์โหลดและติดตั้ง Companion"**
   * ระบบจะแนบ One-time Install Ticket (อายุ 30 นาที) มากับ Metadata ของไฟล์ที่ดาวน์โหลด (`Zone.Identifier`)
3. เปิดไฟล์ `DoctorAssistantCompanion...exe` ที่ดาวน์โหลดมา **1 ครั้ง**
4. **กรณี Windows Defender SmartScreen ขึ้นหน้าต่างสีฟ้า "Windows protected your PC":**
   * กดที่ **`More info`** → กด **`Run anyway`**
5. **สิ่งที่โปรแกรมทำให้อัตโนมัติ (ไม่ต้องใช้สิทธิ์ Administrator ของ Windows):**
   * คัดลอกตัวเองไปไว้ที่ `%LOCALAPPDATA%\SidebarDoctorAssistant\DoctorAssistantCompanion.exe`
   * สร้างไฟล์ตั้งค่า `%LOCALAPPDATA%\SidebarDoctorAssistant\config.json` โดยอ่าน `server_url` และลงทะเบียน Device Token ประจำเครื่องกับ Server ให้อัตโนมัติ
   * สร้าง Shortcut ชื่อ **`Doctor Assistant`** บนหน้าจอ Desktop (รองรับทั้ง Desktop ปกติ, OneDrive Desktop และ Public Desktop)
   * สร้าง Shortcut ในโฟลเดอร์ **Startup** (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`) เพื่อให้เปิดไอคอนพี่หมออัตโนมัติทุกครั้งที่เปิดเครื่อง
6. ตรวจสอบหน้าเว็บ `/install/` จะขึ้นแถบสีเขียว **"ติดตั้งและเชื่อมต่อกับ Server สำเร็จแล้ว!"** พร้อมแสดงชื่อเครื่องและสถานะ Heartbeat

> [!TIP]
> **กรณีดาวน์โหลดแล้วเปิดโปรแกรมขึ้นมาแล้วระบบไม่ทราบ Server URL** (เช่น บราวเซอร์หรือระบบความปลอดภัยตัด NTFS `Zone.Identifier` ออก):
> * ให้คลิกขวาที่ไอคอนพี่หมอมุมจอ → เลือก **"ตั้งค่า Server URL (Admin)..."**
> * นำ URL เช่น `http://<SERVER_IP>:3030` (กดปุ่ม `📋 คัดลอก URL` จากหน้า `/install/`) มาวางแล้วกด **บันทึกการตั้งค่า**

---

### วิธีที่ 2: กระจายติดตั้งจำนวนมากโดยทีม IT (Bulk Rollout ผ่าน Network Share / Flash Drive / Script)

เหมาะสำหรับโรงพยาบาลที่มีห้องตรวจจำนวนมาก และ IT ต้องการนำไฟล์ไปวางติดตั้งให้ครบทุกเครื่องอย่างรวดเร็วโดยไม่ต้องเปิดหน้าเว็บ `/install/` ทีละเครื่อง:

1. เตรียมโฟลเดอร์ชุดติดตั้ง 1 ชุด ประกอบด้วย 2 ไฟล์:
   * **ไฟล์โปรแกรม:** `DoctorAssistantCompanion_v1_build20261109.01.exe` (คัดลอกมาจากโฟลเดอร์ `companion/dist/` บน Server)
   * **ไฟล์ตั้งค่า `config.json`** วางไว้ในโฟลเดอร์เดียวกัน มีเนื้อหาดังนี้ (เปลี่ยน IP เป็นของ Server จริง):
     ```json
     {
       "server_url": "http://192.168.1.10:3030",
       "auto_view": true,
       "open_new_tab": false,
       "always_on_top": true,
       "app_mode": true
     }
     ```
   > *(หมายเหตุ: ตัวติดตั้งใน `companion/installer.py` จะตรวจหา `config.json` ที่อยู่โฟลเดอร์เดียวกับ `.exe` และนำ `server_url` มาใช้ตั้งค่าให้เครื่องตรวจโดยอัตโนมัติ)*
2. ตรวจสอบให้แน่ใจว่าในหน้า Setup Step 2 เปิดตัวเลือก **`อนุญาตให้ติดตั้งและลงทะเบียน Companion ผ่าน HTTP ภายในวง LAN`** ไว้ (ค่าเริ่มต้นเปิดอยู่) และวง LAN ของเครื่องตรวจอยู่ใน `allowedLanSubnets`
3. นำโฟลเดอร์นี้ไปวางใน Network Share (เช่น `\\192.168.1.10\share\DoctorAssistant\`) หรือ Flash Drive แล้วให้เจ้าหน้าที่/IT ดับเบิลคลิก `DoctorAssistantCompanion...exe` 1 ครั้งบนเครื่องตรวจแต่ละเครื่อง
4. โปรแกรมจะคัดลอกตัวเองลง `%LOCALAPPDATA%\SidebarDoctorAssistant\`, สร้าง Shortcut บน Desktop + Startup และส่ง Heartbeat เชื่อมต่อกับ Server ทันที

### ข้อแนะนำเพิ่มเติมสำหรับเครื่องตรวจ (Workstation Policies)
* **Antivirus / Windows Defender:** หากโปรแกรม Antivirus ของโรงพยาบาลสแกนบล็อกไฟล์ที่สร้างใหม่ แนะนำเพิ่ม Exclusion สำหรับโฟลเดอร์ `%LOCALAPPDATA%\SidebarDoctorAssistant`
* **เบราว์เซอร์ที่รองรับ Sidebar App Mode:** เครื่องตรวจควรมี **Google Chrome** หรือ **Microsoft Edge** ติดตั้งอยู่ (Windows 10/11 มี Edge มาให้อยู่แล้ว) Companion จะเปิดหน้าต่างแบบ Dedicated Profile (`DoctorSidebarProfile`) แนบชิดขวาจออัตโนมัติ

---

## 6. ขั้นตอนที่ 5: การจัดการอุปกรณ์ Audit Log สำรองข้อมูล และอัปเดต

### 6.1 การจัดการเครื่อง Companion (`/setup/companion/`)
IT สามารถเปิด `http://<SERVER_IP>:3030/setup/companion/` (ล็อกอินด้วย HOSxP Admin) เพื่อ:
* ตรวจสอบรายชื่อเครื่องตรวจทั้งหมดที่เชื่อมต่อ, สถานะ **ออนไลน์ / ออฟไลน์**, **IP เครื่องจริง**, **IP Gateway** (กรณีผ่าน NAT) และชื่อผู้ใช้ HOSxP ที่กำลังใช้งานอยู่
* ค้นหาเครื่องตรวจตามชื่อเครื่อง, IP หรือชื่อผู้ใช้
* **เพิกถอนสิทธิ์ (Revoke)** หรือ **ลบรายการอุปกรณ์** เมื่อเครื่องถูกปลดระวางหรือเปลี่ยนเครื่องใหม่

### 6.2 การตรวจสอบประวัติการใช้งาน (`/setup/audit/`)
เปิด `http://<SERVER_IP>:3030/setup/audit/` เพื่อตรวจสอบเหตุการณ์ทั้งหมด (ล็อกอิน, ค้นหาผู้ป่วย, เปิดดูข้อมูล Visit, ตั้งค่า Setup, การปฏิเสธสิทธิ์):
* กรองตามช่วงวันที่, ประเภทเหตุการณ์, ผลลัพธ์ (`สำเร็จ` / `ปฏิเสธ` / `ผิดพลาด`), หรือค้นหาตามผู้ใช้/เครื่อง/IP
* ข้อมูล HN/VN จะถูกเข้ารหัสทางเดียวด้วย HMAC-SHA256 เพื่อป้องกันการรั่วไหลของข้อมูลผู้ป่วย

### 6.3 การตรวจสอบข้อเสนอแนะจากผู้ใช้งาน (Feedback)
เมื่อผู้ใช้กด `💬 แจ้งปัญหา` ใน Sidebar ระบบจะบันทึกรายงานลงในไฟล์:
```text
server/data/feedbacks.jsonl
```
*(รวมถึงส่งต่อไปยัง Webhook หากมีการกำหนด `FEEDBACK_WEBHOOK_URL` หรือ `feedbackWebhookUrl`)*

### 6.4 ไฟล์สำคัญที่ควรสำรองข้อมูล (Backup)
ควรกำหนดตารางสำรองไฟล์และโฟลเดอร์ต่อไปนี้ประจำวัน:
* `server/config.json` — การตั้งค่าการเชื่อมต่อ DB, Subnet, รหัส Lab และรายการอุปกรณ์ที่ลงทะเบียน
* `server/data/` — ประกอบด้วย `audit.sqlite`, `audit-fallback.jsonl` และ `feedbacks.jsonl`

### 6.5 การอัปเดตระบบเป็นเวอร์ชันใหม่
เมื่อมีเวอร์ชันใหม่บน GitHub (การอัปเดตจะไม่ทับไฟล์ `server/config.json` และโฟลเดอร์ `server/data/`) — ทั้ง `update.sh` และ `update-windows.bat` จะตรวจจับ **branch ปัจจุบัน** โดยอัตโนมัติ:
* **Linux:**
  ```bash
  cd /opt/LP-Sidebar-Assistant
  sudo bash update.sh
  ```
  *(หากรันคู่ขนานด้วย service แยก สามารถระบุชื่อ service เองได้ เช่น `SERVICE_NAME=doctor-assistant-ai.service sudo -E bash update.sh`)*
* **Windows:**
  * ดับเบิลคลิกไฟล์ **`update-windows.bat`**
  * จากนั้นรีสตาร์ต Service (`nssm restart DoctorAssistantService`) หรือปิดแล้วเปิด `start-server.bat` ใหม่

---

## 7. การแก้ไขปัญหาที่พบบ่อยสำหรับ IT

| ปัญหาที่พบ | สาเหตุ | วิธีแก้ไข |
| :--- | :--- | :--- |
| **หน้า `/install/` หรือ Sidebar ขึ้น `403 เครือข่ายนี้ไม่ได้รับอนุญาต`** | IP ของเครื่องตรวจไม่อยู่ใน `allowedLanSubnets` | เปิด `/setup/` → ขั้นตอนที่ 2 → เพิ่ม Prefix วง LAN ที่หน้า Error แจ้ง (เช่น `10.20.30.`) ลงในช่อง `วงเครือข่ายที่อนุญาต` แล้วกดบันทึก |
| **ล็อกอินหน้า `/setup/` จาก LAN ไม่ผ่าน** | บัญชี HOSxP ที่ใช้ไม่มีสิทธิ์ Admin | ตรวจสอบตาราง `opduser` ใน HOSxP ให้บัญชี IT มีคำว่า `admin`, `it`, `system` หรือ `sys_admin` ในฟิลด์ `groupname` หรือ `accessright` |
| **เผลอปิด Remote Setup หรือถูกบล็อกเข้าหน้า `/setup/`** | ปิด `allowRemoteSetup` หรือระบุ Subnet ผิด | เข้าจากหน้าเครื่อง Server เอง (`http://localhost:3030/setup/`) หรือใช้ SSH Tunnel (`ssh -L 3030:localhost:3030 user@SERVER_IP`) หรือตั้ง `Environment=ALLOW_REMOTE_SETUP=true` ใน `doctor-assistant.service` |
| **ทดสอบ DB ใน Setup ไม่ผ่าน (`readOnly: false`)** | บัญชี MySQL มีสิทธิ์เกิน `SELECT` หรือขาดสิทธิ์อ่านบางตาราง | ใช้คำสั่ง `REVOKE` สิทธิ์เขียนและ `GRANT OPTION` ออก, ตรวจสอบ `SHOW GRANTS FOR CURRENT_USER()`, และตรวจว่าอ่านตาราง `opduser` และตารางหลัก 16 ตารางได้ครบ |
| **ค้นหาชื่อผู้ป่วยภาษาไทยไม่เจอ** | Charset ไม่ตรงกับฐาน HOSxP | เข้า `/setup/` → ขั้นตอนที่ 3 → สลับ `Charset ชื่อผู้ป่วย` ระหว่าง `TIS-620` กับ `UTF-8` แล้วบันทึก |
| **Companion ขึ้น Offline หรือไม่ตรวจจับ HOSxP** | Server URL ไม่ถูกต้อง หรือ Firewall บล็อกพอร์ต 3030 | 1. ตรวจ Firewall บน Server ให้เปิด `TCP 3030`<br>2. ตรวจไฟล์ `%LOCALAPPDATA%\SidebarDoctorAssistant\config.json` บนเครื่องตรวจว่า `server_url` ถูกต้อง<br>3. ตรวจว่า Companion และ HOSxP รันบน Desktop User Session เดียวกัน |
| **ข้อมูล Lab แนวโน้ม (LDL / Hct / uACR / K ฯลฯ) ไม่ขึ้น** | ยังไม่ได้จับคู่ `lab_items_code` | เข้า `/setup/` → ขั้นตอนที่ 3 → กด **`🪄 ค้นหาและจับคู่รหัส Lab อัตโนมัติ`** แล้วตรวจทานรหัสให้ตรงกับของ รพ. ก่อนบันทึก |

---

## 8. Checklist ตรวจสอบความพร้อมก่อนส่งมอบให้ผู้ใช้งาน

| ลำดับ | รายการตรวจสอบ | ผลตรวจ |
| :---: | :--- | :---: |
| 1 | สร้างบัญชี MySQL `SELECT-Only` และทดสอบผ่านในหน้า Setup Step 1 | [ ] |
| 2 | ตั้ง Service Auto-Start (`systemd` บน Linux หรือ `NSSM` บน Windows) และลอง Reboot Server แล้วทำงานต่อได้ | [ ] |
| 3 | เปิด Firewall `TCP 3030` และเพิ่มวง LAN ห้องตรวจทุกจุดครบใน `allowedLanSubnets` | [ ] |
| 4 | จับคู่ `Creatinine` และรหัส Lab แนวโน้มครบใน Setup Step 3 + ตั้ง Charset ภาษาไทยถูกต้อง | [ ] |
| 5 | ทดสอบติดตั้ง Companion บนเครื่องตรวจตัวอย่าง 1 เครื่อง (ผ่าน `/install/` หรือชุดไฟล์ `config.json`) | [ ] |
| 6 | ทดสอบเปิด HOSxP และเลือกคนไข้ แล้ว Sidebar แสดงข้อมูล, ค่าไต, ผลแล็บ และยาถูกต้อง | [ ] |
| 7 | ส่งมอบลิงก์ `http://<SERVER_IP>:3030/install/` และเอกสาร **[คู่มือผู้ใช้งาน (USER_MANUAL.md)](USER_MANUAL.md)** ให้จุดบริการ | [ ] |
| 8 | ตั้ง Schedule สำรองข้อมูล `server/config.json` และ `server/data/` ประจำวัน | [ ] |
