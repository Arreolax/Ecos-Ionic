import { Injectable, NgZone, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { App } from '@capacitor/app';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Preferences } from '@capacitor/preferences';
import { AuthService } from './auth.service';
import { ToastService } from './toast.service';

const PREF_SHAKE_ENABLED = 'shake_camera_enabled';

@Injectable({
  providedIn: 'root',
})
export class MotionService {
  private router = inject(Router);
  private ngZone = inject(NgZone);
  private authService = inject(AuthService);
  private toastService = inject(ToastService);

  /** Estado reactivo para saber si la detección de movimiento está habilitada */
  public isShakeEnabled = signal<boolean>(true);

  // Variables para la detección del agitado (shake)
  private lastX: number | null = null;
  private lastY: number | null = null;
  private lastZ: number | null = null;
  private lastUpdate = 0;
  private shakeCount = 0;
  private lastShakeTimestamp = 0;
  private cooldownUntil = 0;

  // Umbral de aceleración para considerar un movimiento brusco (m/s²)
  private readonly SHAKE_THRESHOLD = 16;
  // Mínimo de movimientos en ráfaga para confirmar un agitado
  private readonly REQUIRED_SHAKES = 2;
  // Ventana máxima de tiempo para completar la ráfaga (ms)
  private readonly SHAKE_WINDOW_MS = 800;
  // Tiempo de espera tras activar la cámara antes de permitir otra detección (ms)
  private readonly COOLDOWN_MS = 2500;

  // Estado de la app (primer plano / segundo plano)
  private isAppActive = true;
  private isListening = false;
  private motionListener = (event: DeviceMotionEvent) => this.handleDeviceMotion(event);

  constructor() {
    this.init();
  }

  /**
   * Inicializa las preferencias, listeners de ciclo de vida y sensor de movimiento.
   */
  private async init(): Promise<void> {
    // Cargar preferencia guardada (por defecto activo)
    const { value } = await Preferences.get({ key: PREF_SHAKE_ENABLED });
    if (value !== null) {
      this.isShakeEnabled.set(value === 'true');
    } else {
      this.isShakeEnabled.set(true);
    }

    // Monitorear si la app está en primer plano
    try {
      App.addListener('appStateChange', (state) => {
        this.isAppActive = state.isActive;
      });
    } catch (e) {
      // Entorno navegador web puro
    }

    document.addEventListener('visibilitychange', () => {
      this.isAppActive = !document.hidden;
    });

    // Iniciar escucha del sensor si está habilitado
    if (this.isShakeEnabled()) {
      this.startListening();
    }

    // En iOS 13+ se requiere pedir permiso explícito por toque del usuario
    this.setupIOSPermissionListener();

    // Exponer helper para pruebas manuales en consola web o emulador
    if (typeof window !== 'undefined') {
      (window as any).simulateShake = () => this.triggerShakeAction();
    }
  }

  /**
   * Configura la solicitud de permiso para DeviceMotionEvent en iOS 13+.
   */
  private setupIOSPermissionListener(): void {
    if (
      typeof window !== 'undefined' &&
      typeof (DeviceMotionEvent as any)?.requestPermission === 'function'
    ) {
      const requestPermissionOnInteraction = async () => {
        try {
          const state = await (DeviceMotionEvent as any).requestPermission();
          if (state === 'granted') {
            this.startListening();
          }
        } catch (err) {
          console.warn('[MotionService] Error al solicitar permiso de acelerómetro:', err);
        }
        window.removeEventListener('click', requestPermissionOnInteraction);
        window.removeEventListener('touchend', requestPermissionOnInteraction);
      };

      window.addEventListener('click', requestPermissionOnInteraction, { once: true });
      window.addEventListener('touchend', requestPermissionOnInteraction, { once: true });
    }
  }

  /**
   * Activa el listener del acelerómetro / devicemotion.
   */
  public startListening(): void {
    if (this.isListening || typeof window === 'undefined') return;

    if ('DeviceMotionEvent' in window) {
      window.addEventListener('devicemotion', this.motionListener, { passive: true });
      this.isListening = true;
      console.log('[MotionService] Sensor de movimiento activado.');
    } else {
      console.warn('[MotionService] DeviceMotionEvent no es soportado en este dispositivo.');
    }
  }

  /**
   * Detiene el listener del sensor.
   */
  public stopListening(): void {
    if (!this.isListening || typeof window === 'undefined') return;

    window.removeEventListener('devicemotion', this.motionListener);
    this.isListening = false;
    this.resetShakeTracking();
    console.log('[MotionService] Sensor de movimiento detenido.');
  }

  /**
   * Activa o desactiva la función desde configuración/perfil.
   */
  public async setShakeEnabled(enabled: boolean): Promise<void> {
    this.isShakeEnabled.set(enabled);
    await Preferences.set({ key: PREF_SHAKE_ENABLED, value: String(enabled) });

    if (enabled) {
      this.startListening();
    } else {
      this.stopListening();
    }
  }

  /**
   * Procesamiento de los datos del acelerómetro.
   */
  private handleDeviceMotion(event: DeviceMotionEvent): void {
    // Si la app está en segundo plano o está deshabilitado, ignorar
    if (!this.isAppActive || !this.isShakeEnabled()) return;

    const now = Date.now();
    // En periodo de cooldown tras haber detectado un shake
    if (now < this.cooldownUntil) return;

    // Obtener aceleración con gravedad o sin gravedad
    const accel = event.accelerationIncludingGravity || event.acceleration;
    if (!accel || accel.x === null || accel.y === null || accel.z === null) return;

    const { x, y, z } = accel;

    if (this.lastX === null || this.lastY === null || this.lastZ === null) {
      this.lastX = x;
      this.lastY = y;
      this.lastZ = z;
      this.lastUpdate = now;
      return;
    }

    const timeDiff = now - this.lastUpdate;
    // Evaluar cada ~60 a 100 milisegundos
    if (timeDiff < 60) return;

    const deltaX = x - this.lastX;
    const deltaY = y - this.lastY;
    const deltaZ = z - this.lastZ;

    // Magnitud del vector de variación de aceleración (Jerk / cambio brusco de fuerza)
    const deltaMagnitude = Math.sqrt(deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ);

    this.lastX = x;
    this.lastY = y;
    this.lastZ = z;
    this.lastUpdate = now;

    // Si la aceleración supera el umbral
    if (deltaMagnitude >= this.SHAKE_THRESHOLD) {
      const timeSinceLastShake = now - this.lastShakeTimestamp;

      // Si el movimiento ocurre dentro de la ventana de tiempo de una ráfaga
      if (timeSinceLastShake < this.SHAKE_WINDOW_MS) {
        this.shakeCount++;
      } else {
        // Primera sacudida de la serie
        this.shakeCount = 1;
      }

      this.lastShakeTimestamp = now;

      // Si se completó el número de sacudidas requerido
      if (this.shakeCount >= this.REQUIRED_SHAKES) {
        this.resetShakeTracking();
        this.cooldownUntil = now + this.COOLDOWN_MS;
        this.triggerShakeAction();
      }
    } else if (now - this.lastShakeTimestamp > this.SHAKE_WINDOW_MS) {
      // Reiniciar si pasó demasiado tiempo sin otro movimiento fuerte
      this.shakeCount = 0;
    }
  }

  private resetShakeTracking(): void {
    this.shakeCount = 0;
    this.lastShakeTimestamp = 0;
    this.lastX = null;
    this.lastY = null;
    this.lastZ = null;
  }

  /**
   * Ejecuta la acción al detectar el agitado:
   * Verifica sesión, da retroalimentación háptica y redirige a la cámara.
   */
  public async triggerShakeAction(): Promise<void> {
    // Ejecutar en la zona de Angular para garantizar actualización inmediata de la UI
    this.ngZone.run(async () => {
      // Solo actuar si está dentro de la aplicación con sesión iniciada
      const isAuth = await this.authService.isAuthenticated();
      if (!isAuth) {
        console.log('[MotionService] Agitado detectado, pero el usuario no ha iniciado sesión.');
        return;
      }

      // Si ya se encuentra en la pantalla de cámara, no re-navegar
      const currentUrl = this.router.url;
      if (currentUrl.includes('/camera')) {
        console.log('[MotionService] Ya se encuentra en la pantalla de cámara.');
        return;
      }

      // Vibración / Haptic feedback para confirmar que se detectó el movimiento
      try {
        await Haptics.impact({ style: ImpactStyle.Heavy });
      } catch (_) {
        // Haptics no soportado en web pura
      }

      // Mensaje toast visual informativo
      this.toastService.info('📷 ¡Teléfono agitado! Abriendo cámara...', 'bottom', 2000);

      // Redirigir a la pantalla de cámara
      await this.router.navigate(['/tabs/camera']);
    });
  }
}
