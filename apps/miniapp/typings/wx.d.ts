declare function App(options: Record<string, unknown>): void;

declare function Page(options: Record<string, unknown>): void;

declare function Component(options: Record<string, unknown>): void;

declare function getCurrentPages(): Array<{ route?: string }>;

declare const console: { warn(...values: unknown[]): void };

declare const wx: {
  createIntersectionObserver(context: unknown, options?: { observeAll?: boolean }): {
    relativeToViewport(margins?: { top?: number; bottom?: number; left?: number; right?: number }): {
      observe(selector: string, callback: (result: { intersectionRatio: number; dataset?: Record<string, string | number> }) => void): void;
    };
    disconnect(): void;
  };
  getEnterOptionsSync?(): { scene: number };
  getLaunchOptionsSync?(): { scene: number };
  showShareMenu(options: { menus: Array<"shareAppMessage" | "shareTimeline"> }): void;
  hideShareMenu(options: { menus: Array<"shareAppMessage" | "shareTimeline"> }): void;
  arrayBufferToBase64(data: ArrayBuffer): string;
  request(options: {
    url: string;
    method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
    data?: unknown;
    header?: Record<string, string>;
    responseType?: "arraybuffer" | "text";
    success(response: { statusCode: number; data: unknown }): void;
    fail(error: { errMsg?: string }): void;
  }): void;
  openDocument(options: {
    filePath: string;
    fileType?: string;
    showMenu?: boolean;
    success?(): void;
    fail?(error: { errMsg?: string }): void;
  }): void;
  chooseMedia(options: {
    count: number;
    mediaType: Array<"image" | "video">;
    sourceType?: Array<"album" | "camera">;
    success(response: {
      tempFiles: Array<{
        tempFilePath: string;
        size: number;
        fileType?: string;
      }>;
    }): void;
    fail?(error: { errMsg?: string }): void;
  }): void;
  getFileSystemManager(): {
    readFile(options: {
      filePath: string;
      success(response: { data: ArrayBuffer }): void;
      fail(error: { errMsg?: string }): void;
    }): void;
    writeFile(options: {
      filePath: string;
      data: string | ArrayBuffer;
      success(): void;
      fail(error: { errMsg?: string }): void;
    }): void;
  };
  env: {
    USER_DATA_PATH: string;
  };
  showModal(options: {
    title: string;
    content: string;
    confirmText?: string;
    cancelText?: string;
    success(response: { confirm: boolean; cancel: boolean }): void;
    fail?(error: { errMsg?: string }): void;
  }): void;
  login(options: {
    success(response: { code: string; errMsg?: string }): void;
    fail(error: { errMsg?: string }): void;
  }): void;
  getAccountInfoSync?(): {
    miniProgram: {
      envVersion: "develop" | "trial" | "release";
    };
  };
  getDeviceInfo?(): { platform?: string };
  getSystemInfoSync?(): { platform?: string };
  showToast(options: { title: string; icon?: "none" | "success" | "error" | "loading" }): void;
  navigateTo(options: { url: string; fail?(): void }): void;
  navigateBack(options?: { delta?: number }): void;
  openPrivacyContract(options?: { success?(): void; fail?(): void }): void;
  onNeedPrivacyAuthorization(
    callback: (
      resolve: (decision: { buttonId?: string; event: "agree" | "disagree" }) => void,
    ) => void,
  ): void;
  previewImage(options: { current: string; urls: string[] }): void;
  setClipboardData(options: { data: string }): void;
  setNavigationBarTitle(options: { title: string }): void;
  stopPullDownRefresh(): void;
  switchTab(options: { url: string }): void;
  getStorageSync(key: string): string;
  setStorageSync(key: string, value: string): void;
  removeStorageSync(key: string): void;
};
