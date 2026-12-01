import { Injectable, inject, signal } from '@angular/core';
import { Camera, CameraResultType, CameraSource, Photo } from '@capacitor/camera';
import { Filesystem } from '@capacitor/filesystem';
import { Platform } from '@ionic/angular';
import { Preferences } from '@capacitor/preferences';
import axios from 'axios';
import { AuthService } from './auth.service';
import { NetworkService } from './network.service';
import { StorageService } from './storage.service';
import { LocationService } from './location.service';
import { normalizeServerBaseUrl } from './url.helper';

const AXIOS_TIMEOUT_MS = 15_000;

export interface Folder {
  id: number | string;
  name: string;
  description?: string | null;
}

export interface UserPhoto {
  id?: number | string;
  localId?: string;
  user_id?: number | string | null;
  title?: string | null;
  description?: string | null;
  image_path?: string;
  file_path?: string;
  file_name?: string;
  folder_id?: number | string | null;
  folder_name?: string | null;
  created_at?: string;
  url?: string;
  webviewPath?: string;
  isFavorite?: boolean;
  favorite?: boolean;
  syncStatus?: 'local' | 'synced';
  latitude?: number | null;
  longitude?: number | null;
  [key: string]: any;
}

export interface PhotoUploadResult {
  success: boolean;
  message: string;
  url?: string;
}

@Injectable({
  providedIn: 'root',
})
export class PhotoService {
  private locationSrv = inject(LocationService);
  private authService = inject(AuthService);
  private networkService = inject(NetworkService);
  private storageService = inject(StorageService);
  private platform = inject(Platform);

  public readonly photos = signal<UserPhoto[]>([]);
  public readonly isLoading = signal<boolean>(false);

  constructor() {}

  /**
   * Obtiene la lista de fotos guardadas en formato compatible con LocationPage
   */
  async getSavedPhotos(): Promise<Array<{ filePath: string; latitude: number; longitude: number; timestamp: string }>> {
    const list = this.photos();
    return list.map(p => ({
      filePath: p.webviewPath || p.file_path || '',
      latitude: p.latitude ?? 0,
      longitude: p.longitude ?? 0,
      timestamp: p.created_at || new Date().toISOString(),
    }));
  }

  /**
   * Resuelve dinámicamente la URL base del servidor desde Preferences de forma saneada
   */
  private async getBaseUrl(): Promise<string> {
    const { value } = await Preferences.get({ key: 'serverConfig' });
    if (value) {
      try {
        const config = JSON.parse(value);
        return normalizeServerBaseUrl(config.ip, config.port);
      } catch (_) {}
    }
    return normalizeServerBaseUrl();
  }

  /**
   * Captura foto con ubicación satelital y la guarda en la galería del teléfono.
   */
  async capturePhotoWithLocation(): Promise<{ photo: Photo; latitude: number; longitude: number }> {
    const perm = await this.locationSrv.requestPermission();
    if (perm.location !== 'granted') {
      throw new Error('Permiso de ubicación denegado.');
    }

    const pos = await this.locationSrv.getCurrentPosition();
    const photo = await Camera.getPhoto({
      resultType: CameraResultType.Uri,
      source: CameraSource.Camera,
      quality: 90,
      saveToGallery: true, // Guarda automáticamente en el carrete/galería del teléfono
    });

    return {
      photo,
      latitude: pos.coords.latitude,
      longitude: pos.coords.longitude,
    };
  }

  /**
   * Toma una fotografía o la selecciona de la galería
   */
  async takePhoto(source: CameraSource = CameraSource.Camera): Promise<Photo> {
    return Camera.getPhoto({
      resultType: CameraResultType.Uri,
      source,
      quality: 90,
      saveToGallery: source === CameraSource.Camera, // Guarda en galería nativa si es cámara
    });
  }

  /**
   * Carga las fotos disponibles: primero desde el almacenamiento local y luego desde el backend si hay conexión.
   */
  async loadSaved(): Promise<void> {
    let user = this.authService.currentUser();
    if (!user) {
      await this.authService.loadStoredUser();
      user = this.authService.currentUser();
    }
    const userId = user && user.id ? user.id : 0;

    this.isLoading.set(true);

    try {
      // 1. Cargar lo que tenemos guardado en memoria local (Cache-First)
      const localPhotos = await this.storageService.getPhotos<UserPhoto>(userId);
      const baseUrl = await this.getBaseUrl();

      if (localPhotos.length > 0) {
        this.photos.set(localPhotos.map(p => this.normalizePhoto(p, baseUrl)));
      }

      // 2. Si no hay usuario activo o no hay conexión a internet, mantenemos las fotos locales
      if (!userId || !this.networkService.isOnline()) {
        return;
      }

      // 3. Consultar el servidor backend PHP
      try {
        const response = await axios.get<{ success: boolean; data: any[]; message?: string }>(
          `${baseUrl}/get_photos.php?user_id=${encodeURIComponent(userId)}`,
          { timeout: AXIOS_TIMEOUT_MS }
        );

        if (response.data && response.data.success && Array.isArray(response.data.data)) {
          const serverPhotos: UserPhoto[] = response.data.data.map((item: any) => {
            const rawPath = item.file_path || item.image_path || '';
            const fullWebviewPath = rawPath.startsWith('http')
              ? rawPath
              : `${baseUrl}/${rawPath.replace(/^\/+/, '')}`;

            return {
              id: item.id,
              user_id: item.user_id,
              file_name: item.file_name,
              file_path: rawPath,
              title: item.title ?? null,
              description: item.description ?? null,
              folder_id: item.folder_id ?? null,
              folder_name: item.folder_name ?? null,
              created_at: item.created_at,
              url: fullWebviewPath,
              webviewPath: fullWebviewPath,
              isFavorite: Number(item.favorite) === 1,
              favorite: Number(item.favorite) === 1,
              syncStatus: 'synced' as const,
            };
          });

          // Conservar fotos locales pendientes que aún no se sincronizan
          const pendingPhotos = localPhotos.filter(p => p.syncStatus === 'local');

          // Unir pendientes locales al principio y luego fotos del servidor
          const merged = [...pendingPhotos, ...serverPhotos];
          this.photos.set(merged.map(p => this.normalizePhoto(p, baseUrl)));

          // Persistir lista unificada en el almacenamiento local del dispositivo
          await this.storageService.savePhotos(userId, merged);
          await this.saveLegacyPhotos(merged);
        }
      } catch (serverError) {
        console.warn('[PhotoService] No se pudo obtener fotos del backend, usando almacenamiento local:', serverError);
      }
    } finally {
      this.isLoading.set(false);
    }
  }

  /**
   * Obtiene las carpetas desde el servidor o caché local.
   */
  async getFolders(): Promise<Folder[]> {
    const defaultFolders: Folder[] = [
      { id: 1, name: 'Todas las Imagenes' },
      { id: 2, name: 'Favoritas' },
      { id: 3, name: 'Sin Carpeta' },
    ];

    try {
      if (this.networkService.isOnline()) {
        const baseUrl = await this.getBaseUrl();
        const response = await axios.get<{ success: boolean; data: Folder[] }>(
          `${baseUrl}/get_folders.php`,
          { timeout: 5000 }
        );

        if (response.data && response.data.success && Array.isArray(response.data.data)) {
          const folderMap = new Map<string, Folder>();
          defaultFolders.forEach(f => folderMap.set(String(f.id), f));
          response.data.data.forEach(f => folderMap.set(String(f.id), f));

          const allFolders = Array.from(folderMap.values());
          await this.storageService.saveFolders(allFolders);
          return allFolders;
        }
      }
    } catch (e) {
      console.warn('[PhotoService] Error al obtener carpetas del backend:', e);
    }

    const cached = await this.storageService.getFolders<Folder>();
    if (cached && cached.length > 0) {
      const folderMap = new Map<string, Folder>();
      defaultFolders.forEach(f => folderMap.set(String(f.id), f));
      cached.forEach(f => folderMap.set(String(f.id), f));
      return Array.from(folderMap.values());
    }

    return defaultFolders;
  }

  /**
   * Guarda y sube la fotografía:
   * - Si hay conexión: la sube al backend PHP y se guarda en la BD MySQL.
   * - Si no hay conexión: se guarda en la memoria del teléfono y se encola para sincronizar automáticamente.
   * - En ambos casos: la imagen física queda guardada localmente en el dispositivo.
   */
  async uploadCapturedPhoto(
    photo: Photo,
    title: string,
    description: string,
    folderId: number | null,
    latitude?: number | null,
    longitude?: number | null
  ): Promise<PhotoUploadResult> {
    let user = this.authService.currentUser();
    if (!user) {
      await this.authService.loadStoredUser();
      user = this.authService.currentUser();
    }
    const userId = user && user.id ? user.id : 1;

    // 1. Obtener datos binarios y base64 de la imagen
    const { blob, base64 } = await this.getPhotoData(photo);
    const fileName = `photo_${Date.now()}_${Math.floor(Math.random() * 1000)}.jpg`;

    // 2. Guardar físicamente en el almacenamiento local persistente del teléfono (Filesystem)
    const localFile = await this.storageService.saveImageLocally(fileName, base64);
    const localWebviewPath = localFile.webviewPath || photo.webPath || photo.path || '';

    // 3. Verificar si hay conexión para subir a la Base de Datos / Backend
    if (this.networkService.isOnline()) {
      try {
        const baseUrl = await this.getBaseUrl();
        const formData = new FormData();
        formData.append('image', blob, fileName);
        formData.append('user_id', String(userId));
        formData.append('title', title.trim());
        formData.append('description', description.trim());
        formData.append('folder_id', String(folderId ?? 3));
        if (latitude !== undefined && latitude !== null) {
          formData.append('latitude', String(latitude));
        }
        if (longitude !== undefined && longitude !== null) {
          formData.append('longitude', String(longitude));
        }

        const response = await axios.post<{ success: boolean; message: string; url?: string }>(
          `${baseUrl}/upload_photo.php`,
          formData,
          {
            headers: { 'Content-Type': 'multipart/form-data' },
            timeout: 30_000,
          }
        );

        if (response.data && response.data.success) {
          const serverUrl = response.data.url || `${baseUrl}/uploads/${userId}/${fileName}`;

          const photoItem: UserPhoto = {
            id: `server_${Date.now()}`,
            user_id: userId,
            title: title.trim(),
            description: description.trim(),
            folder_id: folderId ?? 3,
            folder_name: this.resolveFolderName(folderId),
            created_at: new Date().toISOString(),
            file_name: fileName,
            file_path: serverUrl,
            image_path: serverUrl,
            url: serverUrl,
            webviewPath: localWebviewPath || serverUrl,
            isFavorite: false,
            favorite: false,
            syncStatus: 'synced',
            latitude: latitude ?? null,
            longitude: longitude ?? null,
          };

          await this.addPhotoToLocalState(userId, photoItem);
          // Refrescar en segundo plano desde el backend para sincronizar IDs reales
          this.loadSaved().catch(() => {});

          return {
            success: true,
            message: 'Fotografía guardada con éxito en la base de datos y en tu teléfono.',
            url: serverUrl,
          };
        } else {
          throw new Error(response.data?.message || 'Error del servidor al subir la foto.');
        }
      } catch (err: any) {
        console.warn('[PhotoService] Falló la subida al backend, guardando en modo offline:', err);
        return await this.saveLocallyAndQueue(
          userId,
          fileName,
          base64,
          title,
          description,
          folderId,
          localWebviewPath,
          latitude,
          longitude
        );
      }
    } else {
      // Modo offline: Sin conexión a internet
      return await this.saveLocallyAndQueue(
        userId,
        fileName,
        base64,
        title,
        description,
        folderId,
        localWebviewPath,
        latitude,
        longitude
      );
    }
  }

  /**
   * Guarda la foto en la memoria del teléfono y encola la sincronización para cuando regrese la conexión.
   */
  private async saveLocallyAndQueue(
    userId: number | string,
    fileName: string,
    base64: string,
    title: string,
    description: string,
    folderId: number | null,
    webviewPath: string,
    latitude?: number | null,
    longitude?: number | null
  ): Promise<PhotoUploadResult> {
    const localId = `local_${Date.now()}`;
    const localItem: UserPhoto = {
      id: localId,
      localId,
      user_id: userId,
      title: title.trim(),
      description: description.trim(),
      folder_id: folderId ?? 3,
      folder_name: this.resolveFolderName(folderId),
      created_at: new Date().toISOString(),
      file_name: fileName,
      file_path: webviewPath,
      image_path: webviewPath,
      url: webviewPath,
      webviewPath,
      isFavorite: false,
      favorite: false,
      syncStatus: 'local',
      latitude: latitude ?? null,
      longitude: longitude ?? null,
    };

    // 1. Guardar en memoria local y actualizar vista
    await this.addPhotoToLocalState(userId, localItem);

    // 2. Encolar acción pendiente para SyncService
    await this.storageService.addPendingAction({
      type: 'UPLOAD_PHOTO',
      payload: {
        base64Data: base64,
        fileName,
        title: title.trim(),
        description: description.trim(),
        folderId: folderId ?? 3,
        userId,
        localId,
        latitude: latitude ?? null,
        longitude: longitude ?? null,
      },
    });

    return {
      success: true,
      message: 'Sin conexión con el servidor. Foto guardada en la memoria del teléfono y lista para sincronizarse.',
      url: webviewPath,
    };
  }

  /**
   * Actualiza el estado reactivo y el almacenamiento local
   */
  private async addPhotoToLocalState(userId: number | string, photo: UserPhoto): Promise<void> {
    const current = this.photos();
    const updated = [photo, ...current];
    this.photos.set(updated);
    await this.storageService.savePhotos(userId, updated);
    await this.saveLegacyPhotos(updated);
  }

  /**
   * Actualiza el estado de favorito tanto en servidor como localmente
   */
  async updateFavorite(photo: UserPhoto): Promise<UserPhoto> {
    let user = this.authService.currentUser();
    const userId = user && user.id ? user.id : (photo.user_id || 1);
    const newFavState = !photo.isFavorite;

    const updatedPhoto: UserPhoto = {
      ...photo,
      isFavorite: newFavState,
      favorite: newFavState,
    };

    // Actualizar localmente de inmediato
    const current = this.photos().map(item =>
      (item.id === photo.id || (item.localId && item.localId === photo.localId)) ? updatedPhoto : item
    );
    this.photos.set(current);
    await this.storageService.savePhotos(userId, current);

    // Si tiene ID en servidor y hay conexión, enviar al backend
    if (this.networkService.isOnline() && photo.id && !String(photo.id).startsWith('local_')) {
      try {
        const baseUrl = await this.getBaseUrl();
        await axios.post(
          `${baseUrl}/update_photo.php`,
          {
            id: photo.id,
            user_id: userId,
            folder_id: photo.folder_id ?? 3,
            title: photo.title,
            description: photo.description,
            favorite: newFavState ? 1 : 0,
          },
          { headers: { 'Content-Type': 'application/json' }, timeout: 10000 }
        );
      } catch (error) {
        console.warn('[PhotoService] No se pudo actualizar favorito en el backend:', error);
      }
    } else if (photo.id && !String(photo.id).startsWith('local_')) {
      // Encolar actualización si está offline
      await this.storageService.addPendingAction({
        type: 'UPDATE_PHOTO',
        payload: {
          id: photo.id,
          user_id: userId,
          folder_id: photo.folder_id ?? 3,
          title: photo.title,
          description: photo.description,
          favorite: newFavState ? 1 : 0,
        },
      });
    }

    return updatedPhoto;
  }

  /**
   * Actualiza datos de una foto (título, descripción, carpeta)
   */
  async updatePhoto(photo: UserPhoto): Promise<UserPhoto> {
    let user = this.authService.currentUser();
    const userId = user && user.id ? user.id : (photo.user_id || 1);

    const current = this.photos().map(item =>
      (item.id === photo.id || (item.localId && item.localId === photo.localId)) ? { ...item, ...photo } : item
    );
    this.photos.set(current);
    await this.storageService.savePhotos(userId, current);

    if (this.networkService.isOnline() && photo.id && !String(photo.id).startsWith('local_')) {
      try {
        const baseUrl = await this.getBaseUrl();
        await axios.post(
          `${baseUrl}/update_photo.php`,
          {
            id: photo.id,
            user_id: userId,
            folder_id: photo.folder_id ?? 3,
            title: photo.title,
            description: photo.description,
            favorite: (photo.isFavorite || photo.favorite) ? 1 : 0,
          },
          { headers: { 'Content-Type': 'application/json' }, timeout: 10000 }
        );
      } catch (error) {
        console.warn('[PhotoService] Error al actualizar foto en el backend:', error);
      }
    } else if (photo.id && !String(photo.id).startsWith('local_')) {
      await this.storageService.addPendingAction({
        type: 'UPDATE_PHOTO',
        payload: {
          id: photo.id,
          user_id: userId,
          folder_id: photo.folder_id ?? 3,
          title: photo.title,
          description: photo.description,
          favorite: (photo.isFavorite || photo.favorite) ? 1 : 0,
        },
      });
    }

    return photo;
  }

  /**
   * Elimina una foto tanto local como remotamente
   */
  async deletePhoto(photo: UserPhoto): Promise<{ message: string }> {
    let user = this.authService.currentUser();
    const userId = user && user.id ? user.id : (photo.user_id || 1);

    // 1. Eliminar de la lista local
    const current = this.photos().filter(
      item => item.id !== photo.id && (!photo.localId || item.localId !== photo.localId)
    );
    this.photos.set(current);
    await this.storageService.savePhotos(userId, current);
    await this.saveLegacyPhotos(current);

    // 2. Si tenía archivo guardado localmente, intentar borrarlo
    if (photo.file_name) {
      await this.storageService.deleteLocalImage(photo.file_name);
    }

    // 3. Si estaba en el servidor, comunicar la eliminación
    if (this.networkService.isOnline() && photo.id && !String(photo.id).startsWith('local_')) {
      try {
        const baseUrl = await this.getBaseUrl();
        await axios.post(
          `${baseUrl}/delete_photo.php`,
          { photo_id: photo.id, user_id: userId },
          { headers: { 'Content-Type': 'application/json' }, timeout: 10000 }
        );
      } catch (error) {
        console.warn('[PhotoService] Error al eliminar foto en el backend:', error);
      }
    } else if (photo.id && !String(photo.id).startsWith('local_')) {
      await this.storageService.addPendingAction({
        type: 'DELETE_PHOTO',
        payload: { photo_id: photo.id, user_id: userId },
      });
    }

    return { message: 'Foto eliminada con éxito.' };
  }

  /**
   * Convierte un objeto Photo de Capacitor a Blob y Base64 de forma compatible
   */
  async getPhotoData(photo: Photo): Promise<{ blob: Blob; base64: string }> {
    if (photo.base64String) {
      const base64 = photo.base64String;
      const blob = this.b64toBlob(base64, 'image/jpeg');
      return { blob, base64 };
    }

    if (photo.dataUrl) {
      const blob = this.dataUrlToBlob(photo.dataUrl);
      const base64 = photo.dataUrl.split(',')[1] || '';
      return { blob, base64 };
    }

    if (photo.webPath) {
      try {
        const res = await fetch(photo.webPath);
        const blob = await res.blob();
        const base64 = await this.blobToBase64(blob);
        return { blob, base64 };
      } catch (e) {
        console.warn('[PhotoService] Falló lectura de webPath, intentando alternativa...', e);
      }
    }

    if (this.platform.is('hybrid') && photo.path) {
      const file = await Filesystem.readFile({ path: photo.path });
      const base64 = typeof file.data === 'string' ? file.data : '';
      const blob = this.b64toBlob(base64, 'image/jpeg');
      return { blob, base64 };
    }

    throw new Error('No se pudo procesar la fotografía.');
  }

  async getBlobFromPhoto(photo: Photo): Promise<Blob> {
    const data = await this.getPhotoData(photo);
    return data.blob;
  }

  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = reader.result as string;
        const clean = res.includes(',') ? res.split(',')[1] : res;
        resolve(clean);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  private b64toBlob(b64Data: string, contentType = 'image/jpeg', sliceSize = 512): Blob {
    const cleanB64 = b64Data.includes(',') ? b64Data.split(',')[1] : b64Data;
    const byteCharacters = atob(cleanB64);
    const byteArrays: Uint8Array[] = [];

    for (let offset = 0; offset < byteCharacters.length; offset += sliceSize) {
      const slice = byteCharacters.slice(offset, offset + sliceSize);
      const byteNumbers = new Array(slice.length);
      for (let i = 0; i < slice.length; i++) {
        byteNumbers[i] = slice.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      byteArrays.push(byteArray);
    }

    return new Blob(byteArrays as any[], { type: contentType });
  }

  private dataUrlToBlob(dataUrl: string): Blob {
    const [header, base64] = dataUrl.split(',');
    const mimeMatch = header.match(/data:(.*?);base64/);
    const mime = mimeMatch?.[1] ?? 'image/jpeg';
    return this.b64toBlob(base64, mime);
  }

  private normalizePhoto(photo: UserPhoto, baseUrl = ''): UserPhoto {
    const rawPath = photo.file_path || photo.image_path || photo.url || photo.webviewPath || '';
    let webviewPath = photo.webviewPath || photo.url || rawPath;

    if (
      webviewPath &&
      !webviewPath.startsWith('http') &&
      !webviewPath.startsWith('blob:') &&
      !webviewPath.startsWith('data:') &&
      !webviewPath.startsWith('capacitor:')
    ) {
      if (baseUrl) {
        webviewPath = `${baseUrl}/${webviewPath.replace(/^\/+/, '')}`;
      }
    }

    return {
      ...photo,
      file_name: photo.file_name || rawPath.split('/').pop() || 'photo.jpg',
      webviewPath: webviewPath || rawPath,
      file_path: rawPath,
      image_path: rawPath,
      url: photo.url || webviewPath,
      isFavorite: !!(photo.isFavorite || photo.favorite),
      favorite: !!(photo.favorite || photo.isFavorite),
    };
  }

  private resolveFolderName(folderId: number | null): string {
    const mapping: Record<number, string> = {
      1: 'Todas las Imagenes',
      2: 'Favoritas',
      3: 'Sin Carpeta',
    };
    return mapping[folderId ?? 3] ?? 'Sin Carpeta';
  }

  private async saveLegacyPhotos(photos: UserPhoto[]): Promise<void> {
    try {
      await Preferences.set({
        key: 'ecos_photos',
        value: JSON.stringify(photos.map(p => this.normalizePhoto(p))),
      });
    } catch (_) {}
  }
}
