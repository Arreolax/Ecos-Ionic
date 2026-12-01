import { Component, OnInit, inject, computed, signal, ChangeDetectorRef } from "@angular/core";
import { CommonModule } from "@angular/common";
import { ActivatedRoute } from "@angular/router";
import { FormsModule } from "@angular/forms";
import {
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonGrid,
  IonRow,
  IonCol,
  IonIcon,
  IonButtons,
  IonBackButton,
  IonSpinner,
  ActionSheetController,
  AlertController,
  LoadingController,
  IonRefresher,
  IonRefresherContent,
  IonModal,
  IonItem,
  IonLabel,
  IonInput,
  IonTextarea,
  IonSelect,
  IonSelectOption,
  IonButton,
  IonFooter,
} from "@ionic/angular";
import { ViewWillEnter } from "@ionic/angular";
import { addIcons } from "ionicons";
import {
  trash,
  close,
  informationCircleOutline,
  imagesOutline,
  heart,
  heartOutline,
  pencil,
  shareSocialOutline,
  shareSocial,
  globeOutline,
} from "ionicons/icons";
import type { UserPhoto, Folder } from "../services/photo.service";
import { PhotoService } from "../services/photo.service";
import { AuthService } from "../services/auth.service";
import { NetworkService } from "../services/network.service";
import { LoadingService } from "../services/loading.service";
import { ToastService } from "../services/toast.service";
import { Share } from "@capacitor/share";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Capacitor } from "@capacitor/core";

@Component({
  selector: "app-album-fotos",
  templateUrl: "./album-fotos.page.html",
  styleUrls: ["./album-fotos.page.scss"],
  imports: [
    CommonModule,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonContent,
    IonGrid,
    IonRow,
    IonCol,
    IonIcon,
    IonButtons,
    IonBackButton,
    IonSpinner,
    IonRefresher,
    IonRefresherContent,
    FormsModule,
    IonModal, IonItem, IonLabel, IonInput, IonTextarea, IonSelect, IonSelectOption, IonButton, IonFooter,
  ],
})
export class FolderPhotosPage implements OnInit, ViewWillEnter {
  private route = inject(ActivatedRoute);
  public photoService = inject(PhotoService);
  private authService = inject(AuthService);
  public networkService = inject(NetworkService);
  private actionSheetController = inject(ActionSheetController);
  private alertCtrl = inject(AlertController);
  private loadingCtrl = inject(LoadingController);
  private toastService = inject(ToastService);
  private loadingService = inject(LoadingService);
  private cdr = inject(ChangeDetectorRef);

  public isEditModalOpen = false;
  public editData: Partial<UserPhoto> = {};
  public availableFolders: Folder[] = [];

  public folderId: string | null = null;
  public folderName = "";

  private localRefresh = signal(0);

  public folderPhotos = computed(() => {
    this.localRefresh();
    
    const allPhotos = this.photoService.photos();
    
    if (this.folderId === '1') {
      return allPhotos;
    }

    if (this.folderId === 'favoritas') {
      return allPhotos.filter(p => p.isFavorite || (p as any).favorite);
    }
    
    if (this.folderId === 'sin-carpeta') {
      return allPhotos.filter(p => !p.folder_id);
    }
    
    return allPhotos.filter(p => String(p.folder_id) === String(this.folderId));
  });

  constructor() {
    addIcons({
      trash,
      close,
      informationCircleOutline,
      imagesOutline,
      heart,
      heartOutline,
      pencil,
      shareSocialOutline,
      shareSocial,
      globeOutline,
    });
  }

  public showFolderName(folderId?: string | number | null): boolean {
    if (folderId == null) {
      return false;
    }
    return Number(folderId) > 3;
  }

  ngOnInit() {
    this.folderId = this.route.snapshot.paramMap.get("id");
    const queryName = this.route.snapshot.queryParamMap.get("folderName");

    if (queryName) {
      this.folderName = queryName;
    } else {
      setTimeout(() => {
        const photos = this.folderPhotos();
        this.folderName =
          photos.length > 0 && photos[0].folder_name
            ? photos[0].folder_name
            : this.folderId === "sin-carpeta"
              ? "Sin Carpeta"
              : "Carpeta";
      }, 100);
    }
  }

  async ionViewWillEnter() {
    await this.authService.isAuthenticated();
    await this.photoService.loadSaved();
  }

  async handleRefresh(event: any) {
    try {
      await this.photoService.loadSaved();
    } finally {
      event.target.complete();
    }
  }

  async toggleFavorite(photo: UserPhoto, event: Event) {
    event.stopPropagation();
    if (!photo.id) return;

    try {
      const updated = await this.photoService.updateFavorite(photo);
      this.localRefresh.update(v => v + 1);
      this.presentToast(updated.isFavorite ? 'Añadida a favoritos' : 'Eliminada de favoritos', 'success');
    } catch (error: any) {
      this.localRefresh.update(v => v + 1);
      this.presentToast(error.message || 'Error al actualizar favorito.', 'danger');
    }
  }

  async showActionSheet(photo: UserPhoto) {
    const isOnline = this.networkService.isOnline();

    // Botones del menú de opciones
    const buttons: any[] = [
      {
        text: isOnline ? "Compartir Imagen" : "Compartir Imagen (Sin Conexión)",
        icon: "share-social-outline",
        cssClass: isOnline ? undefined : "action-sheet-disabled-option",
        handler: () => {
          if (isOnline) {
            this.sharePhoto(photo);
            return true;
          } else {
            this.toastService.warning(
              "Para compartir en otras aplicaciones necesitas conexión a internet.",
              "bottom"
            );
            return false;
          }
        },
      },
      {
        text: "Editar Datos",
        icon: "pencil",
        handler: () => {
          setTimeout(() => {
            this.openEditModal(photo);
          }, 300);
        },
      },
      {
        text: "Eliminar Foto",
        role: "destructive",
        icon: "trash",
        handler: () => this.confirmDeletePhoto(photo),
      },
      { text: "Cancelar", icon: "close", role: "cancel" },
    ];

    const actionSheet = await this.actionSheetController.create({
      header: photo.title || "Opciones de Fotografía",
      subHeader: isOnline
        ? (photo.created_at ? `Fecha: ${photo.created_at}` : undefined)
        : "⚠️ Modo sin conexión: opción de compartir deshabilitada",
      buttons,
    });
    await actionSheet.present();
  }

  /**
   * Atajo de compartir directamente desde el botón en la tarjeta de la foto
   */
  async onQuickShare(photo: UserPhoto, event: Event) {
    event.stopPropagation();
    if (!this.networkService.isOnline()) {
      await this.toastService.warning(
        "Para compartir imágenes en otras aplicaciones necesitas conexión a internet.",
        "bottom"
      );
      return;
    }
    await this.sharePhoto(photo);
  }

  /**
   * Convierte un Blob binario a cadena base64
   */
  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => resolve(reader.result as string);
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Comparte la imagen a otras aplicaciones (WhatsApp, Facebook, Instagram, etc.)
   * En dispositivos móviles (Android/iOS) utiliza @capacitor/share adjuntando el archivo real
   * para que WhatsApp y otras redes abran la imagen directamente y no solo un texto o URL.
   */
  async sharePhoto(photo: UserPhoto): Promise<void> {
    if (!this.networkService.isOnline()) {
      await this.toastService.warning(
        "La opción de compartir requiere una conexión activa a internet.",
        "bottom"
      );
      return;
    }

    const title = photo.title || "Recuerdo en Ecos";
    const text = photo.description
      ? `${title} - ${photo.description}`
      : title;
    const photoUrl = photo.url || photo.webviewPath || photo.file_path || "";

    // 1. Obtener la URL compatible con CORS a través de get_file.php para evitar bloqueos del navegador
    let corsSafeUrl = photoUrl;
    if (photoUrl.includes("/uploads/")) {
      const relative = photoUrl.substring(photoUrl.indexOf("uploads/"));
      const originMatch = photoUrl.match(/^(https?:\/\/[^/]+(?:\/[^/]+)?)/);
      if (originMatch) {
        const base = originMatch[1].endsWith("/ecos-ionic")
          ? originMatch[1]
          : `${originMatch[1]}/ecos-ionic`;
        corsSafeUrl = `${base}/get_file.php?file=${encodeURIComponent(relative)}`;
      }
    }

    // 2. En dispositivos móviles nativos (Android / iOS):
    // Usar @capacitor/share enviando el archivo binario nativo (file:// URI)
    if (Capacitor.isNativePlatform()) {
      let nativeFileUri: string | null = null;

      // 2.1 Intentar localizar el archivo en el almacenamiento local permanente
      if (photo.file_name) {
        try {
          const stat = await Filesystem.stat({
            path: `photos/${photo.file_name}`,
            directory: Directory.Data,
          });
          if (stat && stat.uri) {
            nativeFileUri = stat.uri;
          }
        } catch (_) {
          nativeFileUri = null;
        }
      }

      // 2.2 Si no está en almacenamiento local, descargarlo y guardarlo en caché temporal
      if (!nativeFileUri && (corsSafeUrl || photoUrl)) {
        try {
          await this.loadingService.show("Preparando imagen para compartir...");
          const targetUrl = corsSafeUrl || photoUrl;
          const response = await fetch(targetUrl);
          if (response.ok) {
            const blob = await response.blob();
            const base64Data = await this.blobToBase64(blob);
            const cleanBase64 = base64Data.includes(",") ? base64Data.split(",")[1] : base64Data;
            const safeName = photo.file_name || `ecos_share_${Date.now()}.jpg`;

            const savedFile = await Filesystem.writeFile({
              path: `share_cache/${safeName}`,
              data: cleanBase64,
              directory: Directory.Cache,
              recursive: true,
            });
            nativeFileUri = savedFile.uri;
          }
        } catch (downloadErr) {
          console.warn("[Share] Error preparando archivo para compartir nativo:", downloadErr);
        } finally {
          await this.loadingService.dismiss();
        }
      }

      // 2.3 Si se tiene el URI del archivo, compartir mediante @capacitor/share
      if (nativeFileUri) {
        try {
          await Share.share({
            title,
            text,
            files: [nativeFileUri],
            dialogTitle: "Compartir imagen",
          });
          return;
        } catch (shareErr: any) {
          if (
            shareErr.message?.includes("canceled") ||
            shareErr.message?.includes("cancelled") ||
            shareErr.message?.includes("AbortError") ||
            shareErr.name === "AbortError"
          ) {
            // Usuario canceló el menú nativo
            return;
          }
          console.warn("[Share] Falló Share.share nativo con archivo, probando alternativa:", shareErr);
        }
      }
    }

    // 3. Si es navegador web o falló el plugin nativo, intentar Web Share API
    if (navigator.share) {
      try {
        let sharedAsFile = false;

        if (corsSafeUrl) {
          try {
            const response = await fetch(corsSafeUrl);
            if (response.ok) {
              const blob = await response.blob();
              const fileName = photo.file_name || `ecos_foto_${Date.now()}.jpg`;
              const file = new File([blob], fileName, { type: blob.type || "image/jpeg" });

              if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({
                  files: [file],
                  title,
                  text,
                });
                sharedAsFile = true;
              }
            }
          } catch (fileError) {
            console.warn("[Share] No se pudo adjuntar archivo binario en Web Share:", fileError);
          }
        }

        if (!sharedAsFile) {
          await navigator.share({
            title,
            text,
            url: photoUrl.startsWith("http") ? photoUrl : undefined,
          });
        }

        return;
      } catch (err: any) {
        if (err.name === "AbortError") {
          return;
        }
        console.warn("[Share] Web Share API falló o no está soportada:", err);
      }
    }

    // 4. Diálogo de respaldo con opciones directas para navegadores de escritorio
    await this.fallbackShareDialog(photo, photoUrl, text);
  }

  /**
   * Diálogo de respaldo para navegadores de escritorio o entornos sin Web Share API
   */
  private async fallbackShareDialog(photo: UserPhoto, url: string, text: string) {
    const alert = await this.alertCtrl.create({
      header: "Compartir imagen",
      subHeader: "Selecciona una aplicación para compartir:",
      buttons: [
        {
          text: "WhatsApp",
          handler: () => {
            const shareText = encodeURIComponent(`${text} ${url}`);
            window.open(`https://api.whatsapp.com/send?text=${shareText}`, "_blank");
          },
        },
        {
          text: "Facebook",
          handler: () => {
            const fbUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}&quote=${encodeURIComponent(text)}`;
            window.open(fbUrl, "_blank");
          },
        },
        {
          text: "Descargar Imagen",
          handler: () => {
            if (url) {
              const a = document.createElement("a");
              a.href = url;
              a.download = photo.file_name || "foto_ecos.jpg";
              a.target = "_blank";
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              this.toastService.success("Descargando imagen...");
            }
          },
        },
        {
          text: "Copiar Enlace",
          handler: async () => {
            if (url) {
              await navigator.clipboard.writeText(url);
              await this.toastService.success("Enlace de la foto copiado al portapapeles.");
            }
          },
        },
        {
          text: "Cancelar",
          role: "cancel",
        },
      ],
    });
    await alert.present();
  }

  public async openEditModal(photo: UserPhoto) {
    if (this.availableFolders.length === 0) {
      this.availableFolders = await this.photoService.getFolders();
    }
    
    this.editData = { ...photo };
    this.isEditModalOpen = true;

    this.cdr.detectChanges();
  }

  public closeEditModal() {
    this.isEditModalOpen = false;
  }

  public async savePhotoEdits() {
    await this.loadingService.show("Guardando cambios...");
    
    try {
      await this.photoService.updatePhoto(this.editData as UserPhoto);
      
      this.closeEditModal();
      await this.photoService.loadSaved();
      
      await this.loadingService.dismissWithResult("Fotografía actualizada con éxito.", true);
    } catch (error: any) {
      await this.loadingService.dismissWithResult(error.message || "Error al actualizar.", false);
    }
  }

  private async confirmDeletePhoto(photo: UserPhoto) {
    const alert = await this.alertCtrl.create({
      header: "¿Eliminar fotografía?",
      message: "Esta acción borrará la foto permanentemente.",
      buttons: [
        { text: "Cancelar", role: "cancel" },
        {
          text: "Eliminar",
          role: "destructive",
          handler: async () => {
            await this.loadingService.show("Eliminando fotografía...");
            try {
              const res = await this.photoService.deletePhoto(photo);
              await this.loadingService.dismissWithResult(
                res.message || "Foto eliminada con éxito.",
                true,
              );
            } catch (error: any) {
              await this.loadingService.dismissWithResult(
                error.message || "Error al eliminar.",
                false,
              );
            }
          },
        },
      ],
    });
    await alert.present();
  }

  private async presentToast(
    message: string,
    color: "success" | "danger" | "warning" = "success",
  ) {
    if (color === "success") {
      await this.toastService.success(message, "bottom");
    } else if (color === "danger") {
      await this.toastService.error(message, "bottom");
    } else {
      await this.toastService.warning(message, "bottom");
    }
  }
}