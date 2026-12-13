// Exercise Explorer's real IFolderView in a temporary two-shortcut folder on a private desktop.
// Run through desktop-workbench-isolated.py's run_on_private_desktop with a fresh fixture folder.
#include <windows.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <propkey.h>
#include <wrl/client.h>
#include <array>
#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;
struct FreeChildPidl {
    using pointer = PITEMID_CHILD;
    void operator()(pointer id) const noexcept { CoTaskMemFree(id); }
};

static void check(HRESULT hr, const char* step) {
    if (FAILED(hr)) {
        std::cerr << step << " HRESULT=0x" << std::hex << unsigned(hr) << "\n";
        throw std::runtime_error(step);
    }
}

static void pump() {
    MSG msg;
    while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    Sleep(20);
}

static bool equal(POINT a, POINT b) { return a.x == b.x && a.y == b.y; }
static void print_point(POINT p) { std::cout << "[" << p.x << "," << p.y << "]"; }
static std::vector<SORTCOLUMN> read_sort(IFolderView2* view) {
    int count = 0;
    check(view->GetSortColumnCount(&count), "sort column count");
    if (count < 1 || count > 16) throw std::runtime_error("unexpected sort column count");
    std::vector<SORTCOLUMN> columns(count);
    check(view->GetSortColumns(columns.data(), count), "read sort columns");
    return columns;
}
static void write_sort(IFolderView2* view, const std::vector<SORTCOLUMN>& expected) {
    check(view->SetSortColumns(expected.data(), int(expected.size())), "write sort columns");
    for (int attempt = 0; attempt < 100; ++attempt) {
        pump();
        auto actual = read_sort(view);
        if (actual.size() != expected.size()) continue;
        bool match = true;
        for (size_t index = 0; index < expected.size(); ++index) {
            match &= IsEqualPropertyKey(actual[index].propkey, expected[index].propkey) &&
                actual[index].direction == expected[index].direction;
        }
        if (match) return;
    }
    throw std::runtime_error("sort readback disagreed");
}
static bool first_visual_is_a(IFolderView2* view) {
    ComPtr<IShellItemArray> ordered;
    check(view->Items(SVGIO_ALLVIEW | SVGIO_FLAG_VIEWORDER, IID_PPV_ARGS(&ordered)), "items in visual order");
    ComPtr<IShellItem> item;
    check(ordered->GetItemAt(0, &item), "first visual item");
    PWSTR raw{};
    check(item->GetDisplayName(SIGDN_FILESYSPATH, &raw), "read first visual filename");
    bool first_is_a = std::filesystem::path(raw).filename() == L"fixture-A.url";
    CoTaskMemFree(raw);
    return first_is_a;
}
static void check_name_order(IFolderView2* view, bool reversed) {
    for (int attempt = 0; attempt < 100; ++attempt) {
        pump();
        if (first_visual_is_a(view) != reversed) return;
    }
    throw std::runtime_error("visible shortcut order disagreed with name sort");
}

// This path only calls Explorer's read APIs. It does not capture icon labels or paths.
static void physical_read_only() {
    ComPtr<IShellWindows> shell;
    check(CoCreateInstance(CLSID_ShellWindows, nullptr, CLSCTX_LOCAL_SERVER, IID_PPV_ARGS(&shell)), "ShellWindows");
    VARIANT desktop{}, empty{};
    desktop.vt = VT_I4;
    desktop.lVal = CSIDL_DESKTOP;
    long found{};
    ComPtr<IDispatch> dispatch;
    check(shell->FindWindowSW(&desktop, &empty, SWC_DESKTOP, &found, SWFO_NEEDDISPATCH, &dispatch), "desktop dispatch");
    if (!dispatch) throw std::runtime_error("Explorer desktop missing");
    ComPtr<IServiceProvider> services;
    check(dispatch.As(&services), "desktop services");
    ComPtr<IShellBrowser> browser;
    check(services->QueryService(SID_STopLevelBrowser, IID_PPV_ARGS(&browser)), "desktop browser");
    ComPtr<IShellView> shell_view;
    check(browser->QueryActiveShellView(&shell_view), "desktop view");
    HWND hwnd{};
    check(shell_view->GetWindow(&hwnd), "desktop view HWND");
    DWORD view_pid{}, explorer_pid{};
    GetWindowThreadProcessId(hwnd, &view_pid);
    GetWindowThreadProcessId(GetShellWindow(), &explorer_pid);
    if (!view_pid || view_pid != explorer_pid) throw std::runtime_error("unexpected desktop owner");
    ComPtr<IFolderView2> view;
    check(shell_view.As(&view), "desktop IFolderView2");
    int sort_count = -1;
    check(view->GetSortColumnCount(&sort_count), "desktop sort column count");
    if (sort_count < 0 || sort_count > 64) throw std::runtime_error("unexpected physical sort count");
    std::vector<SORTCOLUMN> columns(sort_count);
    if (sort_count) check(view->GetSortColumns(columns.data(), sort_count), "desktop sort columns");
    SORTCOLUMN single{};
    HRESULT first_column = view->GetSortColumns(&single, 1);
    ComPtr<IShellFolderView> legacy;
    HRESULT legacy_hr = shell_view.As(&legacy);
    LPARAM sort_parameter{};
    if (SUCCEEDED(legacy_hr)) legacy_hr = legacy->GetArrangeParam(&sort_parameter);
    int count = 0;
    check(view->ItemCount(SVGIO_ALLVIEW, &count), "desktop icon count");
    std::vector<std::vector<unsigned char>> positions;
    for (int index = 0; index < count; ++index) {
        PITEMID_CHILD id{};
        check(view->Item(index, &id), "desktop icon identity");
        std::unique_ptr<ITEMID_CHILD, FreeChildPidl> child(id);
        POINT pos{};
        check(view->GetItemPosition(id, &pos), "desktop icon position");
        auto bytes = reinterpret_cast<const unsigned char*>(id);
        auto length = ILGetSize(id);
        auto& row = positions.emplace_back(bytes, bytes + length);
        auto pixels = reinterpret_cast<const unsigned char*>(&pos);
        row.insert(row.end(), pixels, pixels + sizeof(pos));
    }
    std::sort(positions.begin(), positions.end());
    uint64_t fingerprint = 14695981039346656037ull;
    for (const auto& row : positions) for (auto b : row) fingerprint = (fingerprint ^ b) * 1099511628211ull;
    HRESULT arranged = view->GetAutoArrange();
    check(arranged, "desktop arrangement");
    std::cout << "{\"status\":\"PASS\",\"physicalExplorer\":true,\"readOnly\":true,\"iconCount\":" << count
              << ",\"positionFingerprint\":\"" << std::hex << fingerprint << std::dec
              << "\",\"autoArrange\":" << (arranged == S_OK ? "true" : "false") << ",\"sortColumns\":[";
    for (size_t n=0; n<columns.size(); ++n) {
        if (n) std::cout << ",";
        std::cout << "{\"pid\":" << columns[n].propkey.pid << ",\"direction\":" << int(columns[n].direction) << "}";
    }
    std::cout << "],\"sortCount\":" << sort_count << ",\"singleReadHRESULT\":" << first_column
              << ",\"singleReadPid\":" << single.propkey.pid << ",\"singleReadDirection\":" << int(single.direction)
              << ",\"legacyGetArrangeHRESULT\":" << legacy_hr << ",\"legacyArrangeParam\":" << sort_parameter << "}\n";
}

static void probe(const std::filesystem::path& folder) {
    wchar_t desktop[256]{};
    DWORD length = 0;
    if (!GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), UOI_NAME, desktop,
            sizeof(desktop), &length) || std::wstring(desktop).find(L"YiLianWorkbenchQA-") != 0)
        throw std::runtime_error("private desktop required");
    if (folder.filename().wstring().find(L"yilian-folder-view-") != 0 ||
        !std::filesystem::equivalent(folder.parent_path(), std::filesystem::temp_directory_path()))
        throw std::runtime_error("temporary fixture folder required");
    for (const auto& item : std::filesystem::directory_iterator(folder)) {
        auto name = item.path().filename();
        if (name != L"fixture-A.url" && name != L"fixture-B.url")
            throw std::runtime_error("unexpected file in fixture folder");
    }

    HWND host = CreateWindowW(L"STATIC", L"QA", WS_OVERLAPPEDWINDOW | WS_VISIBLE,
        0, 0, 1000, 700, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!host) throw std::runtime_error("create window");
    ComPtr<IExplorerBrowser> browser;
    check(CoCreateInstance(CLSID_ExplorerBrowser, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&browser)), "create IExplorerBrowser");
    RECT bounds{0, 0, 960, 630};
    FOLDERSETTINGS settings{FVM_ICON, FWF_NOCLIENTEDGE};
    ComPtr<IFolderViewOptions> options;
    check(browser.As(&options), "browser view options");
    check(options->SetFolderViewOptions(FVO_CUSTOMPOSITION, FVO_CUSTOMPOSITION), "enable folder positioning");
    check(browser->SetOptions(EBO_NOPERSISTVIEWSTATE | EBO_NOTRAVELLOG), "transient view");
    check(browser->Initialize(host, &bounds, &settings), "initialize");
    ComPtr<IShellItem> item;
    check(SHCreateItemFromParsingName(folder.c_str(), nullptr, IID_PPV_ARGS(&item)), "fixture folder");
    check(browser->BrowseToObject(item.Get(), SBSP_ABSOLUTE), "navigate");
    ComPtr<IFolderView2> view;
    int count = 0;
    for (int n = 0; n < 350; ++n) {
        pump();
        if (!view) browser->GetCurrentView(IID_PPV_ARGS(&view));
        if (view && SUCCEEDED(view->ItemCount(SVGIO_ALLVIEW, &count)) && count == 2) break;
    }
    if (count != 2) throw std::runtime_error("two shortcuts required");
    check(view->SetViewModeAndIconSize(FVM_ICON, 48), "icon view");
    check(view->SetCurrentFolderFlags(FWF_AUTOARRANGE | FWF_SNAPTOGRID, 0), "manual positioning in fixture");
    if (view->GetAutoArrange() != S_FALSE) throw std::runtime_error("fixture is auto-arranged");
    for (int n = 0; n < 25; ++n) pump();
    PITEMID_CHILD first_raw{}, second_raw{};
    check(view->Item(0, &first_raw), "first shortcut");
    check(view->Item(1, &second_raw), "second shortcut");
    std::unique_ptr<ITEMID_CHILD, FreeChildPidl> first(first_raw), second(second_raw);
    auto position = [&](PCUITEMID_CHILD id) {
        POINT p{};
        check(view->GetItemPosition(id, &p), "read position");
        return p;
    };
    const POINT before = position(first.get()), other = position(second.get());
    PCUITEMID_CHILD ids[]{first.get()};
    auto move = [&](POINT target) {
        check(view->SelectAndPositionItems(1, ids, &target, SVSI_POSITIONITEM), "position one shortcut");
        for (int n = 0; n < 100; ++n) {
            pump();
            auto observed = position(first.get());
            if (equal(observed, target) && equal(other, position(second.get()))) return observed;
        }
        throw std::runtime_error("readback disagreed with request");
    };
    const POINT after = move({before.x + 300, before.y + 200});
    const POINT restored = move(before);
    check(view->SetCurrentFolderFlags(FWF_AUTOARRANGE, FWF_AUTOARRANGE), "enable arranged icons in positionable view");
    const auto custom_original = read_sort(view.Get());
    write_sort(view.Get(), {{PKEY_ItemTypeText, SORT_ASCENDING}});
    check(view->SetSortColumns(nullptr, 0), "clear positionable view sort columns");
    int custom_empty_count = -1;
    check(view->GetSortColumnCount(&custom_empty_count), "read empty positionable view sort columns");
    if (custom_empty_count != 0) throw std::runtime_error("expected empty positionable view columns");
    write_sort(view.Get(), custom_original);
    view.Reset();
    check(browser->Destroy(), "close manual icon view");
    browser.Reset();
    options.Reset();
    check(CoCreateInstance(CLSID_ExplorerBrowser, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&browser)), "create standard Explorer folder view");
    settings = {FVM_ICON, FWF_AUTOARRANGE};
    check(browser->SetOptions(EBO_NOPERSISTVIEWSTATE | EBO_NOTRAVELLOG), "temporary standard view");
    check(browser->Initialize(host, &bounds, &settings), "initialize standard view");
    check(browser->BrowseToObject(item.Get(), SBSP_ABSOLUTE), "open standard sorted view");
    count = 0;
    for (int n = 0; n < 350; ++n) {
        pump();
        if (!view) browser->GetCurrentView(IID_PPV_ARGS(&view));
        if (view && SUCCEEDED(view->ItemCount(SVGIO_ALLVIEW, &count)) && count == 2) break;
    }
    if (count != 2) throw std::runtime_error("standard view shortcut count");
    check(view->SetViewModeAndIconSize(FVM_ICON, 48), "standard icon view");
    check(view->SetCurrentFolderFlags(FWF_AUTOARRANGE, FWF_AUTOARRANGE), "fixture auto-arrange");
    if (view->GetAutoArrange() != S_OK) throw std::runtime_error("fixture auto-arrange did not activate");
    const auto original_sort = read_sort(view.Get());
    write_sort(view.Get(), {{PKEY_ItemTypeText, SORT_ASCENDING}});
    write_sort(view.Get(), {{PKEY_ItemNameDisplay, SORT_DESCENDING}});
    check_name_order(view.Get(), true);
    write_sort(view.Get(), {{PKEY_ItemNameDisplay, SORT_ASCENDING}});
    check_name_order(view.Get(), false);
    HRESULT no_explicit_sort = view->SetSortColumns(nullptr, 0);
    int no_explicit_count = -1;
    if (SUCCEEDED(no_explicit_sort)) check(view->GetSortColumnCount(&no_explicit_count), "read zero-column setting");
    const bool zero_before = first_visual_is_a(view.Get());
    write_sort(view.Get(), {{PKEY_ItemNameDisplay, zero_before ? SORT_DESCENDING : SORT_ASCENDING}});
    check_name_order(view.Get(), zero_before);
    check(view->SetSortColumns(nullptr, 0), "restore previous empty sort columns");
    for (int n = 0; n < 20; ++n) pump();
    const bool zero_visual_restored = first_visual_is_a(view.Get()) == zero_before;
    write_sort(view.Get(), original_sort);
    std::cout << "{\"status\":\"PASS\",\"adapter\":\"Windows IExplorerBrowser / IFolderView\","
                 "\"fixture_shortcuts\":2,\"before\":";
    print_point(before); std::cout << ",\"after\":"; print_point(after);
    std::cout << ",\"restored\":"; print_point(restored);
    std::cout << ",\"untouched_shortcut\":"; print_point(other);
    std::cout << ",\"auto_arrange_sort\":{\"type_ascending_readback\":true,\"name_ascending_readback\":true,"
                 "\"name_order_verified_in_both_directions\":true,"
                 "\"original_columns_restored\":true,\"empty_sort_hresult\":" << no_explicit_sort
              << ",\"empty_sort_readback_count\":" << no_explicit_count << ",\"custom_position_empty_count\":" << custom_empty_count
              << ",\"empty_sort_restored_visual_order_in_fixture\":" << (zero_visual_restored ? "true" : "false")
              << ",\"original_column_count\":" << original_sort.size() << "}}\n";
    browser->Destroy();
    DestroyWindow(host);
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 2) return 2;
    if (FAILED(OleInitialize(nullptr))) return 3;
    try {
        if (std::wstring(argv[1]) == L"--read-physical") physical_read_only();
        else probe(std::filesystem::canonical(argv[1]));
        OleUninitialize();
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << "\n";
        OleUninitialize();
        return 1;
    }
}
