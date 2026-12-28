# Meetle Recorder

Extension Chrome ghi hình buổi học trên **Google Meet** của [englishmaile.com](https://englishmaile.com): ghi cả hình, giọng học viên và giọng giáo viên.

Hai việc tách riêng:

1. **Ghi hình: ai cũng dùng được, không cần đăng nhập.** Bản ghi nằm trong trình duyệt (IndexedDB), bạn tải về thành file `.mp4`.
2. **Upload lên YouTube hoặc Google Drive: cần đăng nhập** bằng Google của giáo viên (email nằm trong danh sách giáo viên đang dạy do admin quản lý). Đã đăng nhập thì dừng ghi là tự upload.

Ghi ngay trong trình duyệt của giáo viên nên không cần ai vào phòng thêm. Lớp 1-1 vẫn là cuộc gọi 2 người, không dính giới hạn 60 phút của Meet dành cho cuộc gọi từ 3 người.

Cần Chrome 126 trở lên. Bản ghi là file MP4 (H.264 + AAC), mở được bằng QuickTime, điện thoại và Drive. Bản ghi tạo bằng các phiên bản trước 1.0.0 vẫn nằm ở dạng WebM trong danh sách và vẫn tải về/upload được.

## Cài đặt (giáo viên)

1. **[Tải bản mới nhất](https://github.com/chavisnguyen/meetle-extension/releases/latest/download/meetle-recorder.zip)** và giải nén vào một thư mục cố định (đừng xoá thư mục này, Chrome đọc extension từ đó).
2. Mở `chrome://extensions`, bật **Developer mode** (góc trên bên phải).
3. Bấm **Load unpacked** và chọn thư mục vừa giải nén.
4. Bấm biểu tượng ghim extension lên thanh công cụ cho tiện.

Chrome sẽ hiện cảnh báo "extension chế độ nhà phát triển" mỗi lần mở trình duyệt. Bình thường, cứ đóng đi.

## Dùng

**Không đăng nhập (mọi người):**

1. Vào phòng Meet, bấm biểu tượng extension, rồi **Ghi lại tab này**. Trong tab Meet hiện ô **Bắt đầu ghi**: bấm, rồi chọn **Cho phép** trong hộp thoại của Chrome (để bật mục âm thanh của thẻ). Tiếng học viên thu từ tab, extension không phát lại nên không gây vang. Extension không xin quyền micro: tiếng giáo viên lấy đúng từ tiếng Meet gửi cho học viên, nên tắt mic trên Meet thì bản ghi không có tiếng giáo viên. Biểu tượng hiện **IM!** khi bản ghi không có tiếng suốt 2 phút. Nếu popup báo "Tải lại trang Meet": tab Meet mở trước khi cài/cập nhật extension, bấm F5 rồi ghi lại.
2. Xong bấm **Dừng & lưu**. Đóng tab Meet giữa chừng cũng tự dừng và lưu.
3. Trong popup bấm **Bản ghi trong máy**: một tab riêng mở ra, liệt kê mọi bản ghi (ngày giờ, thời lượng, dung lượng, buổi học, Meet, trạng thái). Bấm **Xem** để xem lại, **Tải về** để lấy file `.mp4`, **Xoá** khi không cần nữa. Bản ghi nằm trong trình duyệt tới khi bạn xoá hoặc upload xong (upload xong thì tự xoá khỏi máy), nên tải về xong hãy xoá để khỏi chiếm ổ đĩa.

**Giáo viên (tự upload):**

1. Bấm biểu tượng extension, chọn **Đăng nhập bằng Google** bằng tài khoản giáo viên. Email phải có trong danh sách giáo viên đang dạy, nếu không popup báo lỗi (vẫn ghi và tải về được).
2. Khi đã đăng nhập, popup nhận ra lớp của Meet và gợi ý buổi học gần giờ nhất; nếu sai thì chọn lại. Ô **Tên video trên YouTube** điền sẵn "Lớp - Buổi số - ": ghi tiếp nội dung (ví dụ "Time to Talk unit 3") hoặc sửa cả tên tuỳ ý. Sửa được tới lúc bấm dừng. Bấm **Ghi lại tab này**.
3. Học xong bấm **Dừng & upload** và chờ "Đã upload và xoá khỏi máy".
4. Quên đăng nhập lúc ghi cũng không sao: đăng nhập sau rồi bấm **Upload** ở bản ghi trong danh sách.

Meet không thuộc lớp nào trong hệ thống vẫn ghi được. Popup sẽ cảnh báo và bản ghi vào thư mục **Other** trên Drive.

Trình duyệt tắt đột ngột hay mất mạng: video vẫn nằm trong Chrome. Lần mở Chrome sau, bản ghi dở dang được hoàn tất; nếu đã đăng nhập thì tự upload, nếu chưa thì nằm trong trang **Bản ghi trong máy**.

Khi đang ghi, popup hiện đồng hồ (`● Đang ghi 12:34`) và biểu tượng extension có chữ **REC** để biết đang ghi mà không cần mở popup.

**Máy chủ (api.englishmaile.com) lỗi:** ghi hình và tải về vẫn chạy bình thường. Chỉ upload và đăng nhập cần máy chủ. Upload không được thì bản ghi vẫn ở lại trong máy, trang **Bản ghi trong máy** ghi rõ lý do, bấm **Upload** để thử lại khi máy chủ sống lại. Nếu video đã upload mà máy chủ lỗi ở bước báo cuối, thử lại chỉ báo lại cho máy chủ, không upload lại video.

## Cập nhật

Extension không tự cập nhật. Chân popup ghi số phiên bản đang cài. Có bản mới thì tải lại file zip ở trên, giải nén đè lên thư mục cũ rồi bấm biểu tượng reload của extension ở `chrome://extensions`.

## Cách hoạt động

- `src/background.ts`: đăng nhập (chỉ khi upload), bắt đầu và dừng ghi, mở trang ghi, tải file về (`chrome.downloads`).
- `src/meet-main.ts`: chạy ngay trong trang Meet và ghi ở đó: hình là tab capture chỉ lấy video (Chrome không tắt tiếng tab, extension không phát lại gì ra loa), tiếng là chính tiếng Meet nhận (học viên) và gửi đi (giáo viên, đã qua khử vang của Meet, im khi tắt mic).
- `src/meet-relay.ts`: chuyển từng đoạn ghi từ trang Meet sang offscreen.
- `src/offscreen.ts`: lưu từng đoạn vào IndexedDB. Dừng ghi thì upload nếu đã đăng nhập, không thì giữ lại cho trang quản lý. Cũng làm các việc tải về, upload lại, và hoàn tất bản dở dang khi Chrome mở lại.
- `src/lib/upload.ts`: upload kiểu resumable của Google (YouTube và Drive giống nhau). Video đi thẳng từ trình duyệt, không qua máy chủ.
- `src/popup.ts`, `popup.html`: bắt đầu/dừng ghi, đồng hồ, chọn buổi học, nút mở trang quản lý.
- `src/recordings.ts`, `recordings.html`: trang quản lý bản ghi trong máy (xem, tải về, upload, xoá).

Đăng nhập: `chrome.identity.launchWebAuthFlow` mở `api.englishmaile.com/extension/login`, chuyển sang Google, rồi về lại API. API chỉ cho email của giáo viên đang dạy vào và đưa cho extension một token riêng (30 ngày), kèm trong mọi lệnh gọi sau đó. Extension không cầm quyền vào YouTube hay Drive nào: API tạo sẵn link upload.

API (`/extension/*`):

| Lệnh                                     | Việc                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /extension/login?redirect=`         | bắt đầu đăng nhập Google, cuối cùng redirect về extension với `#token=` hoặc `?error=` |
| `GET /extension/sessions?meetUrl=`       | lớp của link Meet và các buổi quanh hôm nay (`other: true` nếu không thuộc lớp nào)    |
| `POST /extension/uploads`                | link upload cho bản ghi: lên YouTube hoặc Drive do API quyết định; nhận thêm `title`   |
| `POST /extension/sessions/{id}/complete` | đánh dấu buổi học đã ghi, kèm link video                                               |

## Phát triển

```bash
pnpm install
pnpm dev            # build lại khi sửa file
pnpm build          # ra dist/, nạp thư mục dist/ bằng Load unpacked
pnpm check          # định dạng + lint
pnpm exec tsc --noEmit
pnpm test           # unit test
pnpm e2e            # Chromium thật với API, Drive và trang Meet giả (cần: pnpm exec playwright install chromium, ffmpeg)
```

Chưa có test tự động cho cuộc gọi Meet thật (`e2e/meet.ts` dùng trang Meet giả, mở cửa sổ Chrome và phát tiếng thử). Xem `TESTING.md` để thử tay từng bước.

Muốn trỏ extension về API chạy local, trong console của service worker (`chrome://extensions` > Inspect views): `chrome.storage.local.set({apiBase: "http://localhost:8080"})`.

### Phát hành

Sửa xong, **tăng `version` ở cả `public/manifest.json` và `package.json`** rồi push lên `main`. `.github/workflows/release.yml` kiểm tra, build, nén `dist/` thành `meetle-recorder.zip` và tạo release `v<version>`. Link "Tải bản mới nhất" ở trên luôn trỏ tới bản đó. Version đã có release thì workflow bỏ qua, nên quên tăng version thì sẽ không ra bản mới.

ID của extension cố định nhờ trường `key` trong `manifest.json` (là public key), nên giống nhau trên mọi máy.
