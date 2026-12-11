## Bản ghi #1 — 2026-12-08 13:37 — Triển khai đầy đủ 5 yêu cầu YoTutor + Chat 2 chiều + VNPay Sandbox & Escrow

- **Ngày thực hiện**: 2026-12-08
- **Repository**: `d:\DACS2` (`https://github.com/Merlinzyy/Eduv.git`)
- **Trạng thái tổng thể**: Hoàn thành toàn bộ 5 yêu cầu nghiệp vụ (FR-001 → FR-005) và các yêu cầu bổ sung của người dùng; toàn bộ kiểm tra cú pháp và 4 bộ test tự động đều **PASS 100%**.

---

### 1. Bảng Đối Chiếu Mức Độ Hoàn Thành Yêu Cầu

| Hạng mục | Yêu cầu | Kết quả triển khai | Tệp mã nguồn chính |
| :--- | :--- | :--- | :--- |
| **FR-005** | Lưu trữ Cloud PostgreSQL (Supabase) + Storage, bỏ hoàn toàn RAM store | Hoàn thành DDL PostgreSQL + triggers (`database/schema.sql`), adapter `pg.Pool` + `withTransaction` + fallback SQLite **ổ đĩa** (`data/eduv.sqlite` khi chưa có `DATABASE_URL`), Supabase Storage + fallback ổ đĩa (`data/uploads/`). Không dùng `memoryStore` RAM. | [database/schema.sql](file:///d:/DACS2/database/schema.sql), [server/config/db.js](file:///d:/DACS2/server/config/db.js), [server/config/initDb.js](file:///d:/DACS2/server/config/initDb.js), [server/config/supabase.js](file:///d:/DACS2/server/config/supabase.js) |
| **FR-003** | Auth `bcryptjs` + JWT tách phiên theo tab (`sessionStorage`), RBAC 3 vai trò, giữ Demo Quick-Login | Hoàn thành đăng ký/đăng nhập/demo quick-login phát hành JWT thật lưu tại `sessionStorage`; middleware `requireAuth` & `requireRole` bảo vệ toàn bộ API và `/api/admin/*`. | [server/middleware/auth.js](file:///d:/DACS2/server/middleware/auth.js), [server/routes/auth.js](file:///d:/DACS2/server/routes/auth.js), [public/auth.js](file:///d:/DACS2/public/auth.js) |
| **FR-002 + Bổ sung** | Chat 2 chiều thời gian thực (Socket.IO), bố cục 15%/85%, thu nhỏ/tắt, online/offline, biệt danh, unread, gửi link, **gửi ảnh & tệp tài liệu, CẤM TUYỆT ĐỐI video** | Hoàn thành Socket.IO xác thực JWT; khung chat nổi có header nút thu nhỏ (`—`) và tắt (`×`), bố cục desktop `15% / 85%`; đếm chưa đọc (`is_read`), đánh dấu đã xem, trạng thái `online/offline`, biệt danh riêng từng bên, auto-link, upload ảnh (≤5MB) & tệp tài liệu (≤10MB), chặn video theo MIME + đuôi tệp + magic bytes (`400`). Giữ nguyên `readonly` & `hidden`. | [server/socket/chatSocket.js](file:///d:/DACS2/server/socket/chatSocket.js), [server/services/storageService.js](file:///d:/DACS2/server/services/storageService.js), [server/routes/chat.js](file:///d:/DACS2/server/routes/chat.js), [public/chat.js](file:///d:/DACS2/public/chat.js), [public/styles.css](file:///d:/DACS2/public/styles.css) |
| **FR-001 + Bổ sung** | **Gia sư tạo lớp học → Học viên xác nhận tham gia & thanh toán** (VNPay Sandbox HMAC-SHA512) → Escrow giữ tiền → **Tất toán khi cả 2 bên xác nhận hoàn thành** + Ví gia sư + Admin Payments + Chặn duyệt `resign` (`409`) | Hoàn thành luồng `pending` → `awaiting_payment` → `active` (`held_in_escrow`) → `completed` (`released` khi đủ cả 2 cờ `learner_completed` & `tutor_completed`) hoặc `cancelled` (`refunded`). Có trang checkout `/payment-sandbox.html` ký HMAC-SHA512, IPN idempotent, ví gia sư, tab Admin Payments và guardrail `409 Conflict` khi từ bỏ vai trò gia sư. | [server/services/paymentService.js](file:///d:/DACS2/server/services/paymentService.js), [server/routes/classes.js](file:///d:/DACS2/server/routes/classes.js), [server/routes/payments.js](file:///d:/DACS2/server/routes/payments.js), [server/routes/admin.js](file:///d:/DACS2/server/routes/admin.js), [public/payment-sandbox.html](file:///d:/DACS2/public/payment-sandbox.html) |
| **FR-004** | Đánh giá sao (1–5 sao) khi lớp `completed`, trigger tính lại `rating` & `review_count` | Hoàn thành API `POST /api/reviews` (chặn lớp chưa `completed` với `400`, chặn đánh giá trùng với `409`) & `GET /api/reviews/tutor/:tutorId`; trigger SQL tự tính lại điểm & số lượt đánh giá; hiển thị đánh giá trên hồ sơ gia sư và khung chat sau hoàn thành. | [server/routes/reviews.js](file:///d:/DACS2/server/routes/reviews.js), [public/dialogs.js](file:///d:/DACS2/public/dialogs.js) |

---

### 2. Kết Quả Kiểm Thử Tự Động (Từng Giai Đoạn & Tổng Hợp)

#### Lệnh kiểm tra cú pháp (`npm run check`)
- **Kết quả**: **PASS (exit code 0)** trên toàn bộ 23 tệp JavaScript (server + frontend).

#### Bộ kiểm thử tự động (`npm test` — `node --test tests/*.test.js`)

| Giai đoạn | Tệp test | Các kịch bản đã kiểm chứng | Kết quả |
| :--- | :--- | :--- | :--- |
| **Phase 1 & 2** | [tests/phase1-2-auth-db.test.js](file:///d:/DACS2/tests/phase1-2-auth-db.test.js) | Khởi tạo SQLite trên ổ đĩa (không dùng RAM), seed 6 gia sư + `tutor_wallets`, đăng ký/đăng nhập `bcryptjs` + JWT, Demo Quick-Login 3 vai trò độc lập, RBAC trả `401`/`403`, nộp hồ sơ gia sư → bị từ chối khóa 24h (`423`) → được duyệt thành `tutor` + tạo listing + ví. | **PASS** (1/1 · ~899ms) |
| **Phase 3** | [tests/phase3-chat.test.js](file:///d:/DACS2/tests/phase3-chat.test.js) | Chặn Socket.IO không có JWT (`UNAUTHORIZED`), kết nối 2 chiều HV/GS, online presence, gửi text & auto-link real-time, đếm tin chưa đọc & đánh dấu đã xem, biệt danh riêng từng phía không đổi tên thật, upload PNG (`201`), upload PDF (`201`), **chặn video MP4 (`400`) và chặn file MP4 giả mạo đuôi `.jpg` (`400`)**, `readonly` (`409`) & `hidden` (`404 Gia sư không tồn tại`). | **PASS** (1/1 · ~803ms) |
| **Phase 4** | [tests/phase4-payment-escrow.test.js](file:///d:/DACS2/tests/phase4-payment-escrow.test.js) | Gia sư tạo lớp (`pending`) → chặn thanh toán trước xác nhận (`409`) → HV xác nhận (`awaiting_payment`) → tạo đơn VNPay → chặn IPN sai HMAC (`RspCode: 97`) → callback HMAC hợp lệ (`held_in_escrow`, `active`, `+1` học viên, cộng `escrow_balance`) → IPN trùng lặp idempotent (`RspCode: 02`) → **chặn Admin duyệt `resign` (`409`)** → 1 bên xác nhận hoàn thành (chưa tất toán) → đủ 2 bên xác nhận hoàn thành (chuyển `completed`, `released` sang `available_balance`, `-1` học viên) → duyệt `resign` thành công khi hết lớp/tiền giữ → hủy lớp & hoàn tiền (`refunded`). | **PASS** (1/1 · ~1018ms) |
| **Phase 5** | [tests/phase5-reviews-e2e.test.js](file:///d:/DACS2/tests/phase5-reviews-e2e.test.js) | Toàn trình E2E: Đăng ký HV & Ứng viên → Duyệt gia sư mới → Tạo lớp → Chặn review khi `pending`/`active` (`400`) → Thanh toán Sandbox → Hoàn thành 2 chiều → Gửi review 5 sao (`201`) → Chặn review lần 2 (`409`) → Trigger SQL tự cập nhật `rating = 5`, `reviewCount = 1`. | **PASS** (1/1 · ~803ms) |

#### Kiểm thử HTTP & Tài nguyên tĩnh thực tế (Smoke Check)
- Các đường dẫn `/`, `/payment-sandbox.html`, `/socket.io/socket.io.js`, `/auth.js`, `/chat.js`, `/api/config`, `/api/listings` đều trả **`200 OK`** đúng `Content-Type`.

---

### 3. Các Quyết Định Đã Tự Thực Hiện (Chờ Bạn Duyệt)

Vì chạy tự động không gián đoạn theo deadline 1 giờ, các mục thiết kế/kỹ thuật sau đã được tự quyết định. Vui lòng đánh dấu duyệt hoặc ghi chỉnh sửa trực tiếp vào từng dòng:

| STT | Nội dung đã tự quyết định | Lý do / Chi tiết thực thi | Quyết định của bạn |
| :--- | :--- | :--- | :--- |
| 1 | **Phí nền tảng (Platform Fee): `10%`** | Cấu hình qua `PLATFORM_FEE_RATE=0.10`. Ví dụ lớp `1.800.000đ`: phí sàn `180.000đ`, gia sư thực nhận `1.620.000đ` khi tất toán. | Sửa đổi  phí sàn thành 7,2% |
| 2 | **Cơ chế VNPay Sandbox tích hợp sẵn trang `/payment-sandbox.html`** | Do chưa có `VNP_TMN_CODE` thật từ VNPay, hệ thống tạo trang sandbox nội bộ vẫn ký và kiểm tra **HMAC-SHA512** thật qua `/api/payments/vnpay-return` & `/api/payments/vnpay-ipn`. Khi có key thật chỉ cần điền vào `.env` và đặt `PAYMENT_SANDBOX_MODE=false`. | cơ ché này chỉ làm tượng trưng, tức là bản demo mà   người khác nhìn vào biết có phương tthứcthanh toán này. Là 1 pop up hiển thị thông tin thanh toán    |
| 3 | **Database fallback ổ đĩa cục bộ (`data/eduv.sqlite`) khi chưa có `DATABASE_URL` Supabase** | Do chưa có chuỗi kết nối Supabase PostgreSQL trong workspace, hệ thống tự fallback sang SQLite ghi xuống **ổ đĩa** (tuyệt đối không dùng RAM) và hỗ trợ chuyển sang Supabase ngay khi điền `DATABASE_URL` vào `.env`. |   sẽ  tiến hành tạo 1dtb rồi bổ sung đường dẫn đến supabase. Không  sử dụng đến local dtb  |
| 4 | **Storage fallback ổ đĩa (`data/uploads/`) khi chưa có `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`** | Khi chưa cấu hình khóa Supabase Storage, ảnh & tệp chat được lưu xuống ổ đĩa `data/uploads/` và phục vụ qua `/uploads/...`. | chờ có đường dẫn đến supabase. Tuyệt đối không sử dụng local dtb  |
| 5 | **Giới hạn tệp chat & Định dạng tài liệu cho phép** | Ảnh (`jpeg`, `png`, `webp`, `gif`): tối đa **5MB**. Tệp tài liệu (`.pdf`, `.doc`, `.docx`, `.xls`, `.xlsx`, `.ppt`, `.pptx`, `.txt`, `.csv`, `.zip`): tối đa **10MB**. **Chặn tuyệt đối video** (MIME, đuôi tệp và magic bytes). | Duyệt, bổ sung chỉ được gửi tối đa 10 ảnh trong 1 lần gửi, kích thước các file tổng cộng dưới 10MB          |
| 6 | **Khung chat dạng Floating/Docked (nổi góc phải) giữ bố cục 15% / 85%** | Thay cho modal `<dialog>` cũ để người dùng vẫn xem được danh sách gia sư/bản đồ khi chat, có header nút Thu nhỏ (`—`) và Tắt (`×`). Trên màn hình mobile `≤ 690px` tự xếp dọc để dễ bấm. | Duyệt |
| 7 | **Tài khoản mẫu seed trong DB dùng `bcryptjs` + bỏ seed review giả trên bảng `reviews`** | Giữ số liệu hiển thị demo ban đầu trên `listings` nhưng không chèn bản ghi giả vào bảng `reviews` (vì rule chỉ lớp `completed` thật mới có review). | Duyệt |
| 8 | **Một cuộc hội thoại chỉ có tối đa 1 lớp đang mở (`pending` / `awaiting_payment` / `active`) tại một thời điểm** | Tránh gia sư bấm tạo trùng nhiều đề nghị cùng lúc; sau khi lớp cũ `completed` hoặc `cancelled` mới tạo lớp tiếp theo. | Tránh gia sư tạo quá nhiều đề nghị 1 lúc chỉ đúng khi tạo với 1 học viên, gia sử vẫn được phép tạo nhiều  đề nghị với nhiều học viên khác nhau.    |

---

### 4. Các Mục Cần Bạn Điền Phương Án / Cấu Hình Bổ Sung

Những mục dưới đây phụ thuộc vào tài khoản bên ngoài hoặc chính sách vận hành của đồ án — bạn điền trực tiếp vào phần trống bên dưới để áp dụng khi chạy thực tế / bảo vệ đồ án:

#### A. Thông tin kết nối Cloud (Supabase & VNPay Sandbox)
Điền vào tệp `.env` (tạo từ `.env.example`) hoặc ghi lại phương án tại đây:
- **Supabase PostgreSQL `DATABASE_URL`**: đang khởi tạo, sẽ có
- **Supabase `SUPABASE_URL`**:đang khởi tạo, sẽ có`
- **Supabase `SUPABASE_SERVICE_ROLE_KEY`**: đang khởi tạo, sẽ có`
- **Supabase Storage Bucket (`chat-images`) đã tạo ở chế độ Public hay Signed URL?**: Signed URL, chỉ ai thuộc đoạn chat mới có thể xem ảnh trong chính đoạn chat đó.
- **VNPay Sandbox `VNP_TMN_CODE`**: không sử dụng VNPay
- **VNPay Sandbox `VNP_HASH_SECRET`**: không sử dụng VNPay
- **Dùng trang VNPay Sandbox nội bộ hay chuyển hướng sang `sandbox.vnpayment.vn` khi bảo vệ?**: không sử dụng VNPay
- Sử dụng 1 ngân hàng nội địa, ví dụ như techcombank và sử dụng phương án kiểm tra thanh toán như sau:  OCR có thể chỉ đọc, quét số tiền đã chuyển, nội dung chuyển khoản hoặc người nhận/người chuyển rồi đối chiếu với tải khoản ngân hàng được kết nối

#### B. Chính sách nghiệp vụ cần chốt thêm (nếu mở rộng sau)
1. **Chính sách hủy lớp & hoàn tiền khi đang học dở dang (`active`)**:
   - Hiện tại: Cả Học viên hoặc Gia sư bấm "Hủy & Hoàn tiền" trên lớp `active` sẽ hoàn 100% số tiền `held_in_escrow` (chưa trừ số buổi đã học), hoặc Admin xử lý giải ngân/hoàn tiền tại tab Quản trị. (duyệt theo phương án admin giải quyết giải ngân)
   - *Phương án bạn muốn áp dụng (VD: chỉ Admin được hủy lớp đã active, hoặc hoàn theo số buổi còn lại)*:
     `________________________________________________________________________________`
2. **Luồng Rút tiền (`withdrawal`) từ `available_balance` của Ví gia sư**:
   - Hiện tại hệ thống đã có bảng `tutor_wallets`, `wallet_transactions` (loại `'withdrawal'`) và hiển thị số dư khả dụng + lịch sử giao dịch; chưa tạo form gửi yêu cầu rút tiền về ngân hàng gia sư.
   - *Bạn có cần bổ sung form "Yêu cầu rút tiền" cho gia sư và màn hình Admin duyệt chuyển khoản không?*
     Có, gia sư có ví riêng để chứa tiền đã thanh toán và tiền được hoàn hủy.
     Ghi chú thêm: `_________________________________________________________________`
3. **Nếu gia sư đang chờ duyệt `resign` (`readonly`)**:
   - Hiện tại: Chặn mở chat mới, chặn gửi tin nhắn mới, chặn tạo lớp mới; nhưng vẫn cho phép hoàn thành lớp `active` đang dạy dở để tất toán Escrow rồi Admin mới được duyệt `resign`.
   - *Xác nhận phương án*: khi gia sư xác nhận hủy làm gia sư, sẽ tạm thời chặn tin nhắn gửi đến và đi, học viên hoặc gia sư khác vẫn có thể tìm thấy nhưng được thông báo đã ngừng hoạt động. Tuy nhiên, yêu cầu bắt buộc gia sư phải hoàn tất mọi khóa học đã nhận và rút toàn bộ số dư ví.
