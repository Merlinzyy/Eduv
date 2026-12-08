# EduV · Nền tảng kết nối Gia sư & Học viên

Website tìm gia sư theo môn học, hình thức dạy và khu vực (bản đồ Leaflet.js), tích hợp trò chuyện thời gian thực 2 chiều (Socket.IO), tạo lớp học & thanh toán chuyển khoản Techcombank đối chiếu OCR với cơ chế tạm giữ Escrow, ví rút tiền và đánh giá sau hoàn thành khóa học.

## Cài đặt & Chạy cục bộ

Yêu cầu **Node.js 24 trở lên**.

```powershell
npm install
copy .env.example .env
npm start
```

Mở `http://127.0.0.1:3000`.

### Deploy trên Render

Tạo **Web Service** với các thiết lập:

- **Root Directory**: để trống vì `package.json` nằm ở gốc repository.
- **Build Command**: `npm ci`.
- **Start Command**: `npm start`.
- **Environment**: đặt `HOST=0.0.0.0`; dùng biến `PORT` do Render cấp, không cần đặt thủ công.

Server đọc `process.env.PORT` và lắng nghe trên `0.0.0.0` theo [yêu cầu port binding của Render](https://render.com/docs/web-services#port-binding). Khi không có `PORT`, server dùng port `3000` để chạy local. Các biến database, JWT và Supabase được cấu hình trong **Environment** theo `.env.example`.

### Kiểm tra cú pháp & Chạy kiểm thử tự động

```powershell
npm run check
npm test
```

## Tài khoản mẫu (Demo Quick-Login)

Hệ thống dùng JWT lưu riêng theo từng tab (`sessionStorage`), cho phép mở song song 3 tab với 3 vai trò khác nhau trên cùng một trình duyệt:

| Vai trò | Email mẫu | Mật khẩu |
| --- | --- | --- |
| Người dùng / Học viên | `hvien@eduv.test` | `EduvDemo2026!` |
| Gia sư | `linh@eduv.test` | `EduvDemo2026!` |
| Quản trị viên | `admin@eduv.test` | `EduvDemo2026!` |

## Các luồng nghiệp vụ chính

1. **Xác thực & Phân quyền (FR-003)**: `bcryptjs` (async) + JWT (`sessionStorage`), bảo vệ toàn bộ API và `/api/admin/*` bằng middleware RBAC.
2. **Trò chuyện thời gian thực 2 chiều (FR-002)**:
   - Socket.IO xác thực JWT, bố cục khung chat **15% Inbox (trái) / 85% Khung chat (phải)**, header có nút **Thu nhỏ (`—`)** và **Tắt (`×`)**.
   - Hỗ trợ: trạng thái online/offline, đặt biệt danh riêng, đếm tin chưa đọc (`is_read`), auto-link, **gửi tối đa 10 ảnh/tệp tài liệu trong 1 lần gửi với tổng dung lượng nhỏ hơn 10MB**, **từ chối tuyệt đối mọi định dạng video** (MIME, đuôi tệp và magic bytes).
   - Ảnh/tệp lưu ở bucket riêng tư và chỉ truy cập qua **Signed URL** có chữ ký & thời hạn cho đúng thành viên đoạn chat.
3. **Tạo lớp học, Thanh toán Techcombank + OCR & Escrow (FR-001)**:
   - **Gia sư** có thể tạo nhiều đề nghị lớp học đồng thời cho nhiều học viên khác nhau (`pending`).
   - **Học viên** xác nhận tham gia (`awaiting_payment`) và chuyển khoản Techcombank trên pop-up thanh toán, sau đó hệ thống đối chiếu **OCR biên lai** (số tiền, mã nội dung chuyển khoản, tài khoản Techcombank nhận).
   - Tiền vào trạng thái `held_in_escrow` (phí sàn **7,2%**), lớp chuyển `active` và tăng số học viên.
   - Chỉ khi **cả Học viên và Gia sư cùng xác nhận hoàn thành khóa học**, hệ thống mới tất toán (`released`) vào `available_balance` của ví gia sư.
   - Hủy lớp khi đang `active` chỉ **Quản trị viên** được xử lý (giải ngân hoặc hoàn tiền về ví học viên); học viên/gia sư gửi yêu cầu tranh chấp để Admin duyệt.
   - Hỗ trợ gửi **Yêu cầu rút tiền (`withdrawal_requests`)** về tài khoản ngân hàng và Admin duyệt chuyển khoản.
   - Chặn xin ngừng làm gia sư (`409 Conflict`) khi còn khóa học chưa hoàn tất, tiền tạm giữ Escrow, hoặc số dư ví chưa rút hết về 0đ. Khi chờ duyệt ngừng dạy, gia sư vẫn tìm thấy trên tìm kiếm với nhãn **Đã ngừng hoạt động** và chat tạm khóa gửi/nhận tin nhắn mới.
4. **Đánh giá & Xếp hạng (FR-004)**: Chỉ cho phép học viên đánh giá 1–5 sao (1 lần) khi lớp đạt `completed`; trigger SQL tự động cập nhật `rating` và `review_count`.
5. **Lưu trữ (FR-005)**: Hỗ trợ **Supabase Cloud PostgreSQL (`DATABASE_URL`)** + **Supabase Private Storage (`SUPABASE_URL`)**; khi chưa có URL chính thức sẽ tự động chạy **Virtual Supabase PostgreSQL (`@electric-sql/pglite`)** theo đúng `database/schema.sql` và **Virtual Supabase Private Storage (Signed URLs)** — không dùng SQLite hay lưu trữ local disk.
